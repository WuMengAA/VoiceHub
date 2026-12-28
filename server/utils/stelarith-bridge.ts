import { and, asc, eq, gte, lt } from 'drizzle-orm'
import { db } from '~/drizzle/db'
import {
  playTimes,
  schedules,
  songs,
  stelarithAccountBindings,
  stelarithBridgeConfigs
} from '~/drizzle/schema'
import { SERVER_ERROR_CODES } from '~~/server/config/constants'
import { createApiError } from '~~/server/utils/apiError'
import { getServerTimestamp } from '~~/server/utils/serverTime'
import {
  STELARITH_SYNC_WINDOW_DAYS,
  beijingDateWindow,
  computeScheduleSnapshotDigest,
  diffScheduleSnapshots,
  formatBeijingDate,
  normalizeScheduleSnapshot,
  normalizeStelarithBaseUrl,
  parseSyncSummary,
  type StelarithScheduleItem
} from './stelarith-bridge-core'

const BRIDGE_REQUEST_TIMEOUT_MS = 15_000

export interface StelarithBridgeConfigRow {
  id: number
  baseUrl: string
  bridgeToken: string
  lastSyncAt: Date | null
  lastSyncDigest: string | null
  lastSyncStatus: string | null
  lastSyncSummary: string | null
  updatedAt: Date
}

export interface StelarithAccountBindingRow {
  id: number
  userId: number
  stelarithUserId: string | null
  stelarithUsername: string
  displayName: string | null
  campusName: string | null
  boundAt: Date
  verifiedAt: Date
}

export async function getStelarithBridgeConfigRow(): Promise<StelarithBridgeConfigRow | null> {
  const rows = await db
    .select()
    .from(stelarithBridgeConfigs)
    .where(eq(stelarithBridgeConfigs.id, 1))
    .limit(1)
  return (rows[0] as StelarithBridgeConfigRow | undefined) || null
}

export function serializeBridgeConfig(row: StelarithBridgeConfigRow | null) {
  const baseUrl = row?.baseUrl || ''
  const hasToken = Boolean(row?.bridgeToken)
  return {
    baseUrl,
    hasToken,
    configured: Boolean(baseUrl && hasToken),
    lastSyncAt: row?.lastSyncAt ? new Date(row.lastSyncAt).toISOString() : null,
    lastSyncStatus: row?.lastSyncStatus || null,
    lastSyncSummary: parseSyncSummary(row?.lastSyncSummary),
    updatedAt: row?.updatedAt ? new Date(row.updatedAt).toISOString() : null
  }
}

export async function saveStelarithBridgeConfig(input: {
  baseUrl: string
  bridgeToken?: string | null
  clearToken?: boolean
}): Promise<StelarithBridgeConfigRow> {
  let baseUrl: string
  try {
    baseUrl = normalizeStelarithBaseUrl(input.baseUrl)
  } catch (error: any) {
    throw createApiError(400, SERVER_ERROR_CODES.COMMON_INVALID_PARAMS, error.message)
  }
  const existing = await getStelarithBridgeConfigRow()
  let bridgeToken = existing?.bridgeToken || ''
  if (input.clearToken) {
    bridgeToken = ''
  } else if (typeof input.bridgeToken === 'string' && input.bridgeToken.trim()) {
    bridgeToken = input.bridgeToken.trim()
    if (bridgeToken.length > 300) {
      throw createApiError(400, SERVER_ERROR_CODES.COMMON_INVALID_PARAMS, '配对令牌过长')
    }
    if (/\s/.test(bridgeToken)) {
      throw createApiError(400, SERVER_ERROR_CODES.COMMON_INVALID_PARAMS, '配对令牌不能包含空白字符')
    }
  }
  const now = new Date()
  await db
    .insert(stelarithBridgeConfigs)
    .values({ id: 1, baseUrl, bridgeToken, updatedAt: now })
    .onConflictDoUpdate({
      target: stelarithBridgeConfigs.id,
      set: { baseUrl, bridgeToken, updatedAt: now }
    })
  const saved = await getStelarithBridgeConfigRow()
  if (!saved) throw createApiError(500, SERVER_ERROR_CODES.COMMON_INVALID_PARAMS, '保存星集控配对配置失败')
  return saved
}

function assertBridgeConfigured(row: StelarithBridgeConfigRow | null): StelarithBridgeConfigRow {
  if (!row || !row.baseUrl || !row.bridgeToken) {
    throw createApiError(
      400,
      SERVER_ERROR_CODES.COMMON_INVALID_PARAMS,
      '请先在「云端服务配对」中填写服务地址与配对令牌并保存'
    )
  }
  return row
}

async function bridgeRequest(
  row: StelarithBridgeConfigRow,
  path: string,
  init: { method?: string; body?: unknown } = {}
): Promise<any> {
  const base = row.baseUrl.replace(/\/+$/, '')
  let response: Response
  try {
    response = await fetch(`${base}${path}`, {
      method: init.method || 'GET',
      headers: {
        accept: 'application/json',
        'x-voicehub-bridge-token': row.bridgeToken,
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {})
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(BRIDGE_REQUEST_TIMEOUT_MS)
    })
  } catch (error: any) {
    const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError'
    throw new Error(timeout ? '连接星集控服务超时，请检查服务地址或稍后重试' : '无法连接星集控服务，请检查服务地址')
  }
  let payload: any = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  if (!response.ok || payload?.ok === false) {
    const message =
      typeof payload?.message === 'string'
        ? payload.message
        : typeof payload?.error === 'string'
          ? payload.error
          : `HTTP ${response.status}`
    const suffix = response.status === 401 || response.status === 403 ? '（请检查配对令牌）' : ''
    throw new Error(`星集控服务返回：${message}${suffix}`)
  }
  return payload || {}
}

export async function pingStelarithBridge(row: StelarithBridgeConfigRow | null) {
  const config = assertBridgeConfigured(row)
  const data = await bridgeRequest(config, '/api/voicehub-bridge/ping')
  if (!data.ok || data.service !== 'stelarith-cloud') {
    throw new Error('目标服务不是星集控云端，或协议版本不匹配')
  }
  return {
    service: String(data.service),
    version: typeof data.version === 'string' ? data.version : '',
    time: typeof data.time === 'string' ? data.time : '',
    capabilities: Array.isArray(data.capabilities) ? data.capabilities.map(String) : []
  }
}

export async function loadLocalScheduleSnapshot(days = STELARITH_SYNC_WINDOW_DAYS) {
  const win = beijingDateWindow(days)
  const rows = await db
    .select({
      id: schedules.id,
      songId: schedules.songId,
      title: songs.title,
      artist: songs.artist,
      playDate: schedules.playDate,
      sequence: schedules.sequence,
      playTimeId: schedules.playTimeId,
      playTimeName: playTimes.name,
      played: schedules.played
    })
    .from(schedules)
    .innerJoin(songs, eq(schedules.songId, songs.id))
    .leftJoin(playTimes, eq(schedules.playTimeId, playTimes.id))
    .where(
      and(
        eq(schedules.isDraft, false),
        gte(schedules.playDate, win.startUtc),
        lt(schedules.playDate, win.endExclusiveUtc)
      )
    )
    .orderBy(asc(schedules.playDate), asc(schedules.sequence), asc(schedules.id))

  const items = normalizeScheduleSnapshot(
    rows.map((row) => ({
      id: row.id,
      songId: row.songId,
      title: row.title,
      artist: row.artist,
      playDate: formatBeijingDate(row.playDate),
      sequence: row.sequence,
      playTimeId: row.playTimeId,
      playTimeName: row.playTimeName || '',
      played: row.played
    }))
  )
  return {
    days,
    windowStart: win.windowStart,
    windowEnd: win.windowEnd,
    items,
    digest: computeScheduleSnapshotDigest(items)
  }
}

interface CloudScheduleSnapshot {
  items: StelarithScheduleItem[]
  digest: string
  updatedAt: string | null
  updatedBy: string | null
}

async function pullCloudSnapshot(config: StelarithBridgeConfigRow): Promise<CloudScheduleSnapshot> {
  const data = await bridgeRequest(config, '/api/voicehub-bridge/schedules')
  const snapshot = data.snapshot && typeof data.snapshot === 'object' ? data.snapshot : null
  // 云端 GET 返回 { snapshot: 摘要, items: 明细 }；兼容把 items 包在 snapshot 内的旧形状。
  const rawItems = Array.isArray(data.items) ? data.items : snapshot?.items
  const items = normalizeScheduleSnapshot(rawItems || [])
  return {
    items,
    digest: computeScheduleSnapshotDigest(items),
    updatedAt: typeof snapshot?.updatedAt === 'string' ? snapshot.updatedAt : null,
    updatedBy: typeof snapshot?.updatedBy === 'string' ? snapshot.updatedBy : null
  }
}

async function pushCloudSnapshot(
  config: StelarithBridgeConfigRow,
  snapshot: Awaited<ReturnType<typeof loadLocalScheduleSnapshot>>
) {
  const data = await bridgeRequest(config, '/api/voicehub-bridge/schedules', {
    method: 'PUT',
    body: {
      items: snapshot.items,
      windowStart: snapshot.windowStart,
      windowEnd: snapshot.windowEnd,
      generatedAt: new Date(getServerTimestamp()).toISOString(),
      digest: snapshot.digest,
      source: 'voicehub'
    }
  })
  const saved = data.snapshot && typeof data.snapshot === 'object' ? data.snapshot : null
  if (!saved || (saved.digest && saved.digest !== snapshot.digest)) {
    throw new Error('星集控云端返回的排期摘要与 VoiceHub 不一致')
  }
  return {
    updatedAt: typeof saved.updatedAt === 'string' ? saved.updatedAt : null,
    count: Number(saved.count ?? snapshot.items.length)
  }
}

async function applyCloudOrderToLocal(
  localItems: readonly StelarithScheduleItem[],
  cloudItems: readonly StelarithScheduleItem[]
) {
  const localById = new Map(localItems.map((item) => [item.id, item]))
  const cloudById = new Map(cloudItems.map((item) => [item.id, item]))
  if (localById.size !== cloudById.size) return 0
  const updates: Array<{ id: number; sequence: number }> = []
  for (const [id, local] of localById) {
    const remote = cloudById.get(id)
    if (!remote) return 0
    if (
      remote.playDate !== local.playDate ||
      remote.songId !== local.songId ||
      (remote.playTimeId ?? null) !== (local.playTimeId ?? null)
    ) {
      return 0 // 结构不一致：不擅自改动本地排期，回退为 VoiceHub 推送覆盖
    }
    if (remote.sequence !== local.sequence) updates.push({ id, sequence: remote.sequence })
  }
  if (updates.length === 0) return 0
  await db.transaction(async (tx) => {
    for (const update of updates) {
      await tx
        .update(schedules)
        .set({ sequence: update.sequence })
        .where(eq(schedules.id, update.id))
    }
  })
  return updates.length
}

async function updateSyncState(
  patch: Partial<Pick<StelarithBridgeConfigRow, 'lastSyncAt' | 'lastSyncDigest' | 'lastSyncStatus' | 'lastSyncSummary'>>
) {
  await db
    .update(stelarithBridgeConfigs)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(stelarithBridgeConfigs.id, 1))
}

export async function runStelarithScheduleSync(row: StelarithBridgeConfigRow | null) {
  const config = assertBridgeConfigured(row)
  let local = await loadLocalScheduleSnapshot()
  let cloud: CloudScheduleSnapshot
  try {
    cloud = await pullCloudSnapshot(config)
  } catch (error: any) {
    const message = String(error?.message || '拉取星集控云端排期失败')
    await updateSyncState({
      lastSyncStatus: 'error',
      lastSyncSummary: JSON.stringify({ error: message, at: new Date().toISOString() })
    })
    throw createApiError(502, SERVER_ERROR_CODES.COMMON_INVALID_PARAMS, message)
  }

  const lastSyncAtMs = config.lastSyncAt ? new Date(config.lastSyncAt).getTime() : 0
  const cloudUpdatedMs = cloud.updatedAt ? Date.parse(cloud.updatedAt) : 0
  let direction: 'same' | 'voicehub_to_cloud' | 'cloud_to_voicehub' = 'same'
  let conflict = false
  let pulledUpdates = 0

  const initialDiff = diffScheduleSnapshots(local.items, cloud.items)
  if (initialDiff.same) {
    direction = 'same'
  } else {
    const localUnchangedSinceLast =
      Boolean(config.lastSyncDigest) && config.lastSyncDigest === initialDiff.localDigest
    const cloudChangedSinceLast =
      Boolean(cloud.updatedAt) && cloudUpdatedMs > lastSyncAtMs && cloud.items.length > 0
    if (initialDiff.sameIds && localUnchangedSinceLast && cloudChangedSinceLast) {
      pulledUpdates = await applyCloudOrderToLocal(local.items, cloud.items)
    }
    if (pulledUpdates > 0) {
      direction = 'cloud_to_voicehub'
      local = await loadLocalScheduleSnapshot()
    } else {
      conflict = Boolean(config.lastSyncDigest) && !localUnchangedSinceLast && cloud.items.length > 0
      try {
        const pushed = await pushCloudSnapshot(config, local)
        direction = 'voicehub_to_cloud'
        cloud = {
          ...cloud,
          items: local.items,
          digest: local.digest,
          updatedAt: pushed.updatedAt,
          updatedBy: 'voicehub'
        }
      } catch (error: any) {
        const message = String(error?.message || '推送排期到星集控云端失败')
        await updateSyncState({
          lastSyncStatus: 'error',
          lastSyncSummary: JSON.stringify({ error: message, at: new Date().toISOString() })
        })
        throw createApiError(502, SERVER_ERROR_CODES.COMMON_INVALID_PARAMS, message)
      }
    }
  }

  const finalDiff = diffScheduleSnapshots(local.items, cloud.items)
  const now = new Date()
  const summary = {
    direction,
    conflict: conflict && direction === 'voicehub_to_cloud',
    localCount: local.items.length,
    cloudBeforeCount: initialDiff.cloudCount,
    cloudAfterCount: cloud.items.length,
    pulledUpdates,
    same: finalDiff.same,
    localDigest: local.digest,
    cloudDigest: cloud.digest,
    cloudUpdatedAt: cloud.updatedAt,
    windowStart: local.windowStart,
    windowEnd: local.windowEnd,
    windowDays: local.days,
    syncedAt: now.toISOString()
  }
  await updateSyncState({
    lastSyncAt: now,
    lastSyncDigest: local.digest,
    lastSyncStatus: 'success',
    lastSyncSummary: JSON.stringify(summary)
  })
  return summary
}

export function serializeAccountBinding(row: StelarithAccountBindingRow | null) {
  if (!row) return null
  return {
    stelarithUserId: row.stelarithUserId || '',
    username: row.stelarithUsername,
    displayName: row.displayName || row.stelarithUsername,
    campusName: row.campusName || '',
    boundAt: row.boundAt ? new Date(row.boundAt).toISOString() : null,
    verifiedAt: row.verifiedAt ? new Date(row.verifiedAt).toISOString() : null
  }
}

export async function getStelarithAccountBinding(userId: number) {
  const rows = await db
    .select()
    .from(stelarithAccountBindings)
    .where(eq(stelarithAccountBindings.userId, userId))
    .limit(1)
  return (rows[0] as StelarithAccountBindingRow | undefined) || null
}

export async function saveStelarithAccountBinding(
  userId: number,
  account: {
    stelarithUserId: string
    username: string
    displayName: string
    campusName: string
  }
) {
  const existingOther = await db
    .select({ userId: stelarithAccountBindings.userId })
    .from(stelarithAccountBindings)
    .where(eq(stelarithAccountBindings.stelarithUsername, account.username))
    .limit(1)
  if (existingOther[0] && existingOther[0].userId !== userId) {
    throw createApiError(409, SERVER_ERROR_CODES.COMMON_INVALID_PARAMS, '该星集控账号已绑定其他 VoiceHub 账号')
  }
  const now = new Date()
  const existing = await getStelarithAccountBinding(userId)
  if (existing) {
    await db
      .update(stelarithAccountBindings)
      .set({
        stelarithUserId: account.stelarithUserId,
        stelarithUsername: account.username,
        displayName: account.displayName,
        campusName: account.campusName,
        verifiedAt: now
      })
      .where(eq(stelarithAccountBindings.userId, userId))
  } else {
    await db.insert(stelarithAccountBindings).values({
      userId,
      stelarithUserId: account.stelarithUserId,
      stelarithUsername: account.username,
      displayName: account.displayName,
      campusName: account.campusName,
      boundAt: now,
      verifiedAt: now
    })
  }
  return serializeAccountBinding(await getStelarithAccountBinding(userId))
}

export async function removeStelarithAccountBinding(userId: number) {
  await db.delete(stelarithAccountBindings).where(eq(stelarithAccountBindings.userId, userId))
}