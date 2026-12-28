import { requireAdminRouteAccess } from '~~/server/utils/admin-route-access'
import { recordAdminAudit } from '~~/server/utils/admin-audit'
import { SERVER_ERROR_CODES } from '~~/server/config/constants'
import { createApiError } from '~~/server/utils/apiError'
import {
  getStelarithBridgeConfigRow,
  pingStelarithBridge
} from '~~/server/utils/stelarith-bridge'

export default defineEventHandler(async (event) => {
  const user = requireAdminRouteAccess(event)
  try {
    const configRow = await getStelarithBridgeConfigRow()
    const result = await pingStelarithBridge(configRow)
    await recordAdminAudit(event, 'stelarith.bridge.ping', {
      targetType: 'stelarith_bridge',
      targetId: 'ping',
      summary: { service: result.service, version: result.version, actorId: user.id }
    })
    return { ok: true, ...result }
  } catch (error: any) {
    if (typeof error?.statusCode === 'number') throw error
    throw createApiError(502, SERVER_ERROR_CODES.COMMON_INVALID_PARAMS, String(error?.message || '连接星集控服务失败'))
  }
})