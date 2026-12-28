import { requireAdminRouteAccess } from '~~/server/utils/admin-route-access'
import { recordAdminAudit } from '~~/server/utils/admin-audit'
import { SERVER_ERROR_CODES } from '~~/server/config/constants'
import { createApiError } from '~~/server/utils/apiError'
import {
  getStelarithBridgeConfigRow,
  runStelarithScheduleSync
} from '~~/server/utils/stelarith-bridge'

export default defineEventHandler(async (event) => {
  const user = requireAdminRouteAccess(event)
  try {
    const configRow = await getStelarithBridgeConfigRow()
    const result = await runStelarithScheduleSync(configRow)
    await recordAdminAudit(event, 'stelarith.schedule.sync', {
      targetType: 'stelarith_bridge',
      targetId: 'schedules',
      summary: {
        direction: result.direction,
        localCount: result.localCount,
        cloudBeforeCount: result.cloudBeforeCount,
        cloudAfterCount: result.cloudAfterCount,
        conflict: result.conflict,
        actorId: user.id
      }
    })
    return { ok: true, ...result }
  } catch (error: any) {
    if (typeof error?.statusCode === 'number') throw error
    throw createApiError(500, SERVER_ERROR_CODES.COMMON_INVALID_PARAMS, '星集控排期同步失败')
  }
})