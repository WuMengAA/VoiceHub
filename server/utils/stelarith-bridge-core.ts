import { createHash } from 'node:crypto'

/** 星集控排期同步窗口：今日（北京时间）起 14 天。 */
export const STELARITH_SYNC_WINDOW_DAYS = 14
export const STELARITH_MAX_SNAPSHOT_ITEMS = 5000

export interface StelarithScheduleItem {
  id: number
  songId: number
  title: string
  artist: string
  /** YYYY-MM-DD（北京时间，落库为 UTC 零点） */
  playDate: string
  sequence: number
  playTimeId: number | null
  playTimeName: string
  played: boolean
}

function clip(value: unknown, max = 300): string {
  const text = typeof value === 'string' ? value : value == null ? '' : String(value)
  return text.trim().slice(0, max)
}

/** 校验并规范化星集控服务地址（只允许 http/https，不允许凭据、查询、hash）。 */
export function normalizeStelarithBaseUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('请填写星集控服务地址')
  }
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new Error('星集控服务地址不是合法 URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('星集控服务地址必须以 http:// 或 https:// 开头')
  }
  if (url.username || url.password) {
    throw new Error('星集控服务地址不能包含用户名或密码')
  }
  if (url.search || url.hash) {
    throw new Error('星集控服务地址不能包含查询参数或锚点')
  }
  const normalized = `${url.origin}${url.pathname.replace(/\/+$/, '')}`
  if (normalized.length > 300) {
    throw new Error('星集控服务地址过长')
  }
  return normalized
}

/** 北京时间日期（YYYY-MM-DD）。 */
export function formatBeijingDate(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

export function beijingDateWindow(days = STELARITH_SYNC_WINDOW_DAYS, now = new Date()) {
  const windowStart = formatBeijingDate(now)
  const startUtc = new Date(`${windowStart}T00:00:00.000Z`)
  const endExclusiveUtc = new Date(startUtc)
  endExclusiveUtc.setUTCDate(endExclusiveUtc.getUTCDate() + days)
  const lastDayUtc = new Date(endExclusiveUtc)
  lastDayUtc.setUTCDate(lastDayUtc.getUTCDate() - 1)
  return {
    days,
    windowStart,
    windowEnd: lastDayUtc.toISOString().slice(0, 10),
    startUtc,
    endExclusiveUtc,
  }
}

/** 校验并规范化快照行；用于本地快照、云端快照与接口输入三处共用。 */
export function normalizeScheduleSnapshot(input: unknown): StelarithScheduleItem[] {
  if (!Array.isArray(input)) throw new Error('排期快照必须是数组')
  if (input.length > STELARITH_MAX_SNAPSHOT_ITEMS) throw new Error('排期快照条数超出上限')
  const seen = new Set<number>()
  const items: StelarithScheduleItem[] = []
  for (let index = 0; index < input.length; index += 1) {
    const row = input[index] as Record<string, unknown> | null
    if (!row || typeof row !== 'object') throw new Error(`第 ${index + 1} 条排期格式无效`)
    const id = Number(row.id)
    const songId = Number(row.songId)
    const sequence = Number(row.sequence)
    const playDate = clip(row.playDate, 10)
    const playTimeRaw = row.playTimeId
    const playTimeId =
      playTimeRaw === null || playTimeRaw === undefined || playTimeRaw === ''
        ? null
        : Number(playTimeRaw)
    if (!Number.isInteger(id) || id <= 0) throw new Error(`第 ${index + 1} 条排期 id 无效`)
    if (seen.has(id)) throw new Error(`排期 id ${id} 重复`)
    if (!Number.isInteger(songId) || songId <= 0) throw new Error(`排期 ${id} 的歌曲 id 无效`)
    if (!Number.isInteger(sequence) || sequence <= 0) {
      throw new Error(`排期 ${id} 的序号无效`)
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(playDate) || playDate.startsWith('0000-')) {
      throw new Error(`排期 ${id} 的日期无效`)
    }
    if (playTimeId !== null && (!Number.isInteger(playTimeId) || playTimeId <= 0)) {
      throw new Error(`排期 ${id} 的时段 id 无效`)
    }
    seen.add(id)
    items.push({
      id,
      songId,
      title: clip(row.title, 300),
      artist: clip(row.artist, 300),
      playDate,
      sequence,
      playTimeId,
      playTimeName: clip(row.playTimeName, 120),
      played: Boolean(row.played)
    })
  }
  return items.sort(compareScheduleItems)
}

export function compareScheduleItems(a: StelarithScheduleItem, b: StelarithScheduleItem): number {
  if (a.playDate !== b.playDate) return a.playDate < b.playDate ? -1 : 1
  if (a.sequence !== b.sequence) return a.sequence - b.sequence
  return a.id - b.id
}

/**
 * 快照摘要只覆盖“身份 + 日期 + 顺序 + 时段 + 歌曲”，不含 played 这类会随播放变化的字段；
 * 这样播完一首歌不会让两端误判排期有改动。
 */
export function computeScheduleSnapshotDigest(items: readonly StelarithScheduleItem[]): string {
  const lines = [...items]
    .sort((a, b) => a.id - b.id)
    .map(
      (item) =>
        `${item.id}|${item.playDate}|${item.sequence}|${item.songId}|${item.playTimeId ?? ''}`
    )
  return createHash('sha256').update(lines.join('\n')).digest('hex')
}

export interface SnapshotDiff {
  localDigest: string
  cloudDigest: string
  localCount: number
  cloudCount: number
  same: boolean
  sameIds: boolean
}

export function diffScheduleSnapshots(
  local: readonly StelarithScheduleItem[],
  cloud: readonly StelarithScheduleItem[]
): SnapshotDiff {
  const localIds = new Set(local.map((item) => item.id))
  const cloudIds = new Set(cloud.map((item) => item.id))
  const sameIds =
    localIds.size === cloudIds.size && [...localIds].every((id) => cloudIds.has(id))
  const localDigest = computeScheduleSnapshotDigest(local)
  const cloudDigest = computeScheduleSnapshotDigest(cloud)
  return {
    localDigest,
    cloudDigest,
    localCount: local.length,
    cloudCount: cloud.length,
    same: localDigest === cloudDigest,
    sameIds
  }
}

export function parseSyncSummary(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}