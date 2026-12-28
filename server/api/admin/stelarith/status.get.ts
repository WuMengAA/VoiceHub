import { requireAdminRouteAccess } from '~~/server/utils/admin-route-access'
import {
  getStelarithAccountBinding,
  getStelarithBridgeConfigRow,
  loadLocalScheduleSnapshot,
  serializeAccountBinding,
  serializeBridgeConfig
} from '~~/server/utils/stelarith-bridge'

export default defineEventHandler(async (event) => {
  const user = requireAdminRouteAccess(event)
  const [configRow, binding, snapshot] = await Promise.all([
    getStelarithBridgeConfigRow(),
    getStelarithAccountBinding(user.id),
    loadLocalScheduleSnapshot()
  ])
  return {
    ok: true,
    account: serializeAccountBinding(binding),
    bridge: serializeBridgeConfig(configRow),
    schedule: {
      days: snapshot.days,
      windowStart: snapshot.windowStart,
      windowEnd: snapshot.windowEnd,
      count: snapshot.items.length
    }
  }
})