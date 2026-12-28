import assert from 'node:assert/strict'
import test from 'node:test'
import {
  STELARITH_SYNC_WINDOW_DAYS,
  beijingDateWindow,
  computeScheduleSnapshotDigest,
  diffScheduleSnapshots,
  normalizeScheduleSnapshot,
  normalizeStelarithBaseUrl,
  type StelarithScheduleItem
} from '../../server/utils/stelarith-bridge-core.ts'
import {
  StelarithAccountError,
  extractCookieHeader,
  normalizePortalIdentity,
  verifyStelarithAccountCredentials
} from '../../server/utils/stelarith-account.ts'

const baseItem: StelarithScheduleItem = {
  id: 1,
  songId: 11,
  title: '晴天',
  artist: '周杰伦',
  playDate: '2026-12-28',
  sequence: 1,
  playTimeId: 2,
  playTimeName: '午间',
  played: false
}

test('星集控服务地址校验：仅接受干净的 http/https 地址', () => {
  assert.equal(normalizeStelarithBaseUrl('https://xingjikong.245959623.xyz///'), 'https://xingjikong.245959623.xyz')
  assert.equal(normalizeStelarithBaseUrl('http://127.0.0.1:8788'), 'http://127.0.0.1:8788')
  assert.throws(() => normalizeStelarithBaseUrl('ftp://example.com'), /http/)
  assert.throws(() => normalizeStelarithBaseUrl('https://user:pass@example.com'), /用户名或密码/)
  assert.throws(() => normalizeStelarithBaseUrl('https://example.com/?a=1'), /查询参数/)
  assert.throws(() => normalizeStelarithBaseUrl(''), /服务地址/)
})

test('同步窗口按北京时间今日起 14 天', () => {
  const beforeMidnightUtc = beijingDateWindow(STELARITH_SYNC_WINDOW_DAYS, new Date('2026-12-28T15:59:00.000Z'))
  assert.equal(beforeMidnightUtc.windowStart, '2026-12-28')
  assert.equal(beforeMidnightUtc.windowEnd, '2027-01-10')
  assert.equal(beforeMidnightUtc.startUtc.toISOString(), '2026-12-28T00:00:00.000Z')
  assert.equal(beforeMidnightUtc.endExclusiveUtc.toISOString(), '2027-01-11T00:00:00.000Z')

  const afterMidnightUtc = beijingDateWindow(STELARITH_SYNC_WINDOW_DAYS, new Date('2026-12-28T16:01:00.000Z'))
  assert.equal(afterMidnightUtc.windowStart, '2026-12-29')
  assert.equal(afterMidnightUtc.windowEnd, '2027-01-11')
})

test('排期快照规范化：拒绝重复 id 与非法字段并规范化排序', () => {
  const normalized = normalizeScheduleSnapshot([
    { ...baseItem, id: 2, sequence: 2, title: ' 青花瓷 ' },
    baseItem
  ])
  assert.equal(normalized[0].id, 1)
  assert.equal(normalized[1].id, 2)
  assert.equal(normalized[1].title, '青花瓷')
  assert.throws(() => normalizeScheduleSnapshot([baseItem, baseItem]), /重复/)
  assert.throws(() => normalizeScheduleSnapshot([{ ...baseItem, playDate: '2026/12/28' }]), /日期无效/)
  assert.throws(() => normalizeScheduleSnapshot([{ ...baseItem, sequence: 0 }]), /序号无效/)
  assert.throws(() => normalizeScheduleSnapshot([{ ...baseItem, playTimeId: -1 }]), /时段/)
  assert.throws(() => normalizeScheduleSnapshot('bad'), /数组/)
})

test('快照摘要只看身份/日期/顺序/时段/歌曲，不受播放态与数组顺序影响', () => {
  const second = { ...baseItem, id: 2, songId: 12, sequence: 2, title: '青花瓷' }
  const digestA = computeScheduleSnapshotDigest([baseItem, second])
  const digestB = computeScheduleSnapshotDigest([
    { ...second, played: true, title: '改名不影响' },
    { ...baseItem, played: true }
  ])
  assert.equal(digestA, digestB)
  const reordered = computeScheduleSnapshotDigest([baseItem, { ...second, sequence: 1 }])
  assert.notEqual(digestA, reordered)
})

test('快照差异识别：同 id 不同顺序 vs 不同集合', () => {
  const second = { ...baseItem, id: 2, sequence: 2 }
  const cloudReordered = [second, { ...baseItem, sequence: 2 }]
  const diff = diffScheduleSnapshots([baseItem, second], cloudReordered)
  assert.equal(diff.same, false)
  assert.equal(diff.sameIds, true)
  assert.equal(diff.localCount, 2)
  assert.equal(diff.cloudCount, 2)

  const otherIds = diffScheduleSnapshots([baseItem], [second])
  assert.equal(otherIds.sameIds, false)
  assert.equal(otherIds.same, false)
})

test('星集控账号门户：登录态 Cookie 提取与身份归一化', () => {
  assert.equal(
    extractCookieHeader(['sid=abc; Path=/; HttpOnly', 'theme=dark; Max-Age=3600', 'oops']),
    'sid=abc; theme=dark'
  )
  const identity = normalizePortalIdentity({
    user: { id: 7, username: ' Alice ', displayName: '爱丽丝' },
    member: { campus_name: '咸林中学' }
  })
  assert.deepEqual(identity, {
    stelarithUserId: '7',
    username: 'alice',
    displayName: '爱丽丝',
    campusName: '咸林中学'
  })
  assert.throws(() => normalizePortalIdentity({ user: null }), StelarithAccountError)
})

test('星集控账号门户：校验密码后携带 Cookie 拉取 /api/portal/me，不保存密码', async () => {
  const calls: Array<{ url: string; init: any }> = []
  const mockFetch = (async (url: string, init: any) => {
    calls.push({ url, init })
    if (url.endsWith('/api/portal/login')) {
      return new Response(JSON.stringify({ ok: true, csrf: 'csrf-1' }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'portal_sid=s1; Path=/; HttpOnly' }
      })
    }
    if (url.endsWith('/api/portal/me')) {
      return new Response(
        JSON.stringify({
          ok: true,
          user: { id: 9, username: 'teacher01', displayName: '王老师' },
          member: { campus_name: '咸林中学' }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  const verified = await verifyStelarithAccountCredentials({
    username: ' Teacher01 ',
    password: 'secret-password',
    portalBase: 'https://oauth.example.test/',
    fetchImpl: mockFetch
  })
  assert.equal(verified.username, 'teacher01')
  assert.equal(verified.campusName, '咸林中学')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, 'https://oauth.example.test/api/portal/login')
  assert.deepEqual(JSON.parse(calls[0].init.body), { username: 'teacher01', password: 'secret-password' })
  assert.equal(calls[1].url, 'https://oauth.example.test/api/portal/me')
  assert.equal(calls[1].init.headers.cookie, 'portal_sid=s1')
})

test('星集控账号门户：密码错误与上游不可用分别归类', async () => {
  const wrongFetch = (async () =>
    new Response(JSON.stringify({ ok: false, error: '用户名或密码错误' }), { status: 401 })) as typeof fetch
  await assert.rejects(
    () =>
      verifyStelarithAccountCredentials({
        username: 'a',
        password: 'b',
        portalBase: 'https://oauth.example.test',
        fetchImpl: wrongFetch
      }),
    (error: any) => error instanceof StelarithAccountError && error.code === 'INVALID_CREDENTIALS'
  )

  const downFetch = (async () => {
    throw new Error('network down')
  }) as typeof fetch
  await assert.rejects(
    () =>
      verifyStelarithAccountCredentials({
        username: 'a',
        password: 'b',
        portalBase: 'https://oauth.example.test',
        fetchImpl: downFetch
      }),
    (error: any) => error instanceof StelarithAccountError && error.code === 'UPSTREAM_UNAVAILABLE'
  )
})