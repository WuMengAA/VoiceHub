import { z } from 'zod'
import { requireAdminRouteAccess } from '~~/server/utils/admin-route-access'
import { SERVER_ERROR_CODES } from '~~/server/config/constants'
import { createApiError } from '~~/server/utils/apiError'
import { recordAdminAudit } from '~~/server/utils/admin-audit'
import {
  saveStelarithBridgeConfig,
  serializeBridgeConfig
} from '~~/server/utils/stelarith-bridge'

const bodySchema = z.object({
  baseUrl: z.string().min(1).max(300),
  bridgeToken: z.string().max(300).optional(),
  clearToken: z.boolean().optional()
})

export default defineEventHandler(async (event) => {
  const user = requireAdminRouteAccess(event)
  const parsed = bodySchema.safeParse(await readBody(event))
  if (!parsed.success) {
    throw createApiError(400, SERVER_ERROR_CODES.COMMON_INVALID_PARAMS, '配对配置参数无效')
  }
  const saved = await saveStelarithBridgeConfig(parsed.data)
  await recordAdminAudit(event, 'stelarith.bridge.config', {
    targetType: 'stelarith_bridge',
    targetId: 'config',
    summary: { baseUrl: saved.baseUrl, hasToken: Boolean(saved.bridgeToken), actorId: user.id }
  })
  return { ok: true, bridge: serializeBridgeConfig(saved) }
})