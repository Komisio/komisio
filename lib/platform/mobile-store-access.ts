import { z } from 'zod'
import { mobileStoreIdentity, MobileRequestError } from './mobile-seller'
import { readHostSupport } from '../engine/host-support'
import { similarEnabled } from '../engine/similar-items'

const membership = z.object({
  tenant_id: z.uuid(),
  role: z.enum(['owner', 'admin']),
  tenants: z.object({ id: z.uuid(), name: z.string().min(1) }),
})
export async function mobileStoreAccess(request: Request) {
  const { client, userId } = await mobileStoreIdentity(request)
  if (await readHostSupport(client))
    throw new MobileRequestError('FORBIDDEN', 403)
  // A seller's current store and a staff session never grant admin access.
  const { data, error } = await client
    .from('tenant_members')
    .select('tenant_id,role,tenants(id,name)')
    .eq('user_id', userId)
    .in('role', ['owner', 'admin'])
  if (error || !data) throw Error('MEMBERSHIPS_UNAVAILABLE')
  const stores = data.flatMap((row) => {
    const result = membership.safeParse({
      ...row,
      tenants: Array.isArray(row.tenants) ? row.tenants[0] : row.tenants,
    })
    if (!result.success) return []
    const { tenant_id, tenants } = result.data
    return tenants.id === tenant_id && similarEnabled(tenant_id)
      ? [tenants]
      : []
  })
  return { client, stores }
}
