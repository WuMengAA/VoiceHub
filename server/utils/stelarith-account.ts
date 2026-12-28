/** 星集控 / 星璃账号门户（oauth.245959623.xyz）凭据校验客户端。 */

export const STELARITH_ACCOUNT_PORTAL_DEFAULT = 'https://oauth.245959623.xyz'
const ACCOUNT_FETCH_TIMEOUT_MS = 10_000

export type StelarithAccountErrorCode =
  | 'INVALID_CREDENTIALS'
  | 'UPSTREAM_UNAVAILABLE'
  | 'INVALID_RESPONSE'

export class StelarithAccountError extends Error {
  code: StelarithAccountErrorCode
  constructor(code: StelarithAccountErrorCode, message: string) {
    super(message)
    this.name = 'StelarithAccountError'
    this.code = code
  }
}

export interface VerifiedStelarithAccount {
  stelarithUserId: string
  username: string
  displayName: string
  campusName: string
}

export function resolveStelarithAccountPortalBase(raw?: string | null): string {
  const base = (raw || process.env.STELARITH_ACCOUNT_PORTAL || STELARITH_ACCOUNT_PORTAL_DEFAULT).trim()
  return base.replace(/\/+$/, '')
}

/** 把 Set-Cookie 数组压成请求门户用的 Cookie 头（只取 name=value，不落日志）。 */
export function extractCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((line) => String(line || '').split(';')[0]?.trim() || '')
    .filter((pair) => pair.includes('='))
    .join('; ')
}

export function normalizePortalIdentity(me: any): VerifiedStelarithAccount {
  const user = me?.user
  if (!user || typeof user !== 'object') {
    throw new StelarithAccountError('INVALID_RESPONSE', '星集控账号服务返回了无法识别的账号信息')
  }
  const username = String(user.username || '').trim().toLowerCase()
  if (!username) {
    throw new StelarithAccountError('INVALID_RESPONSE', '星集控账号信息缺少用户名')
  }
  const member = me?.member && typeof me.member === 'object' ? me.member : null
  const campus = me?.campus && typeof me.campus === 'object' ? me.campus : null
  const displayName = String(user.displayName || user.name || username).trim()
  const campusName = String(
    member?.campus_name || member?.campusName || campus?.name || ''
  ).trim()
  return {
    stelarithUserId: String(user.id ?? user.userId ?? user.uid ?? username).slice(0, 120),
    username: username.slice(0, 120),
    displayName: displayName.slice(0, 120),
    campusName: campusName.slice(0, 120)
  }
}

function getSetCookies(headers: Headers): string[] {
  const withGetter = headers as Headers & { getSetCookie?: () => string[] }
  if (typeof withGetter.getSetCookie === 'function') return withGetter.getSetCookie()
  const raw = headers.get('set-cookie')
  return raw ? [raw] : []
}

async function readJson(response: Response): Promise<any> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

/**
 * 用星集控账号密码向官方账号门户换取一次登录态，再拉 /api/portal/me 确认身份。
 * 密码与门户 Cookie 只在本次函数内使用，不写日志、不落库。
 */
export async function verifyStelarithAccountCredentials(options: {
  username: string
  password: string
  portalBase?: string | null
  fetchImpl?: typeof fetch
}): Promise<VerifiedStelarithAccount> {
  const username = String(options.username || '').trim().toLowerCase()
  const password = String(options.password || '')
  if (!username || !password) {
    throw new StelarithAccountError('INVALID_CREDENTIALS', '请输入星集控账号和密码')
  }
  const base = resolveStelarithAccountPortalBase(options.portalBase)
  const fetchImpl = options.fetchImpl || fetch

  let loginResponse: Response
  try {
    loginResponse = await fetchImpl(`${base}/api/portal/login`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
      signal: AbortSignal.timeout(ACCOUNT_FETCH_TIMEOUT_MS)
    })
  } catch {
    throw new StelarithAccountError('UPSTREAM_UNAVAILABLE', '星集控账号服务暂时不可用，请稍后重试')
  }

  const loginBody = await readJson(loginResponse)
  if (loginResponse.status === 401 || loginResponse.status === 403) {
    throw new StelarithAccountError('INVALID_CREDENTIALS', '星集控账号或密码不正确')
  }
  if (!loginResponse.ok || loginBody?.ok === false) {
    throw new StelarithAccountError(
      'UPSTREAM_UNAVAILABLE',
      loginResponse.status >= 500 ? '星集控账号服务暂时不可用，请稍后重试' : '星集控账号校验失败'
    )
  }

  const cookieHeader = extractCookieHeader(getSetCookies(loginResponse.headers))
  let meResponse: Response
  try {
    meResponse = await fetchImpl(`${base}/api/portal/me`, {
      method: 'GET',
      headers: { accept: 'application/json', ...(cookieHeader ? { cookie: cookieHeader } : {}) },
      signal: AbortSignal.timeout(ACCOUNT_FETCH_TIMEOUT_MS)
    })
  } catch {
    throw new StelarithAccountError('UPSTREAM_UNAVAILABLE', '星集控账号服务暂时不可用，请稍后重试')
  }
  const meBody = await readJson(meResponse)
  if (!meResponse.ok || meBody?.ok === false || !meBody?.user) {
    throw new StelarithAccountError('INVALID_CREDENTIALS', '星集控账号登录态校验失败，请重试')
  }
  return normalizePortalIdentity(meBody)
}