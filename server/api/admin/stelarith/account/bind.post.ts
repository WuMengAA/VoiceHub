import { z } from 'zod'
import { requireAdminRouteAccess } from '~~/server/utils/admin-route-access'
import { recordAdminAudit } from '~~/server/utils/admin-audit'
import { SERVER_ERROR_CODES } from '~~/server/config/constants'
import { createApiError } from '~~/server/utils/apiError'
import {
  StelarithAccountError,
  verifyStelarithAccountCredentials
} from '~~/server/utils/stelarith-account'
import { saveStelarithAccountBinding } from '~~/server/utils/stelarith-bridge'

const bodySchema = z.object({
  username: z.string().trim().min(1).max(120),
  password: z.string().min(1).max(300)
})

export default defineEventHandler(async (event) => {
  const user = requireAdminRouteAccess(event)
  const parsed = bodySchema.safeParse(await readBody(event))
  if (!parsed.success) {
    throw createApiError(400, SERVER_ERROR_CODES.COMMON_INVALID_PARAMS, '请输入星集控账号和密码')
  }
  let verified
  try {
    verified = await verifyStelarithAccountCredentials(parsed.data)
  } catch (error: any) {
    if (error instanceof StelarithAccountError) {
      throw createApiError(
        error.code === 'INVALID_CREDENTIALS' ? 400 : 502,
        SERVER_ERROR_CODES.COMMON_INVALID_PARAMS,
        error.message
      )
    }
    throw createApiError(502, SERVER_ERROR_CODES.COMMON_INVALID_PARAMS, '星集控账号校验失败，请稍后重试')
  }
  try {
    const account = await saveStelarithAccountBinding(user.id, verified)
    await recordAdminAudit(event, 'stelarith.account.bind', {
      targetType: 'stelarith_account',
      targetId: verified.username,
      summary: { username: verified.username, actorId: user.id }
    })
    return { ok: true, account }
  } catch (error: any) {
    if (typeof error?.statusCode === 'number') throw error
    if (error?.code === '23505') {
      throw createApiError(409, SERVER_ERROR_CODES.COMMON_INVALID_PARAMS, '该星集控账号已绑定其他 VoiceHub 账号')
    }
    throw createApiError(500, SERVER_ERROR_CODES.COMMON_INVALID_PARAMS, '保存星集控账号绑定失败')
  }
})