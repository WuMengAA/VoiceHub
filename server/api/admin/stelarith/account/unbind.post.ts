import { requireAdminRouteAccess } from '~~/server/utils/admin-route-access'
import { recordAdminAudit } from '~~/server/utils/admin-audit'
import {
  getStelarithAccountBinding,
  removeStelarithAccountBinding
} from '~~/server/utils/stelarith-bridge'

export default defineEventHandler(async (event) => {
  const user = requireAdminRouteAccess(event)
  const existing = await getStelarithAccountBinding(user.id)
  await removeStelarithAccountBinding(user.id)
  if (existing) {
    await recordAdminAudit(event, 'stelarith.account.unbind', {
      targetType: 'stelarith_account',
      targetId: existing.stelarithUsername,
      summary: { username: existing.stelarithUsername, actorId: user.id }
    })
  }
  return { ok: true }
})