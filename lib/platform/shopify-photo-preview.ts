import { createHash } from 'node:crypto'
import type { requirePlatform } from './context'
import { z } from 'zod'
import type { Role } from './permissions'

// Called only with the authenticated active membership. This grants no
// Shopify access and must never be treated as permission to publish.
export function shopifyPhotoPreviewEnabled(
  active: { id: string; role: Role },
  supporting: boolean,
  configured: string | undefined,
): boolean {
  if (
    supporting ||
    (active.role !== 'owner' && active.role !== 'admin') ||
    !configured?.trim()
  )
    return false
  const stores = configured.split(',').map((id) => id.trim().toLowerCase())
  return (
    stores.every((id) => z.uuid().safeParse(id).success) &&
    stores.includes(active.id.toLowerCase())
  )
}

// Derive a stable per-login namespace without passing the session ID or
// access token to the gallery. Never use this value for authorization.
export async function shopifyPhotoPreviewScope(
  ctx: Awaited<ReturnType<typeof requirePlatform>>,
  active: { id: string; role: Role },
) {
  if (
    !shopifyPhotoPreviewEnabled(
      active,
      !!ctx.support,
      process.env.KOMISIO_SHOPIFY_PHOTO_PREVIEW_TENANTS,
    )
  )
    return null

  try {
    const { data } = await ctx.client.auth.getClaims()
    if (data?.claims.sub !== ctx.user.id || !data.claims.session_id) return null
    return createHash('sha256')
      .update(
        JSON.stringify([
          ctx.user.id,
          data.claims.session_id,
          active.id,
          active.role,
        ]),
      )
      .digest('hex')
  } catch {
    // An unavailable preview must not prevent use of the original gallery.
    return null
  }
}
