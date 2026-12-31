import { platformContext } from '@/lib/platform/context'
import { shopifyPhotoPreviewScope } from '@/lib/platform/shopify-photo-preview'

// Recheck the live cookie and membership before restoring a cached view.
// This endpoint accepts no identifiers and returns no photos or credentials.
export async function GET() {
  const headers = { 'Cache-Control': 'private, no-store' }
  if (
    process.env.KOMISIO_INTAKE_ENABLED !== 'true' ||
    !process.env.KOMISIO_SHOPIFY_PHOTO_PREVIEW_TENANTS
  )
    return new Response(null, { status: 404, headers })
  const ctx = await platformContext()
  if (
    !ctx?.active ||
    ctx.mfaRequired ||
    !ctx.user.email_confirmed_at ||
    ctx.user.app_metadata.komisio_password_recovery_pending === true
  )
    return new Response(null, { status: 403, headers })
  const scope = await shopifyPhotoPreviewScope(ctx, ctx.active)
  return scope
    ? Response.json({ scope }, { headers })
    : new Response(null, { status: 403, headers })
}
