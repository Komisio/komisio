import { handleRegistrationNotices } from '@/lib/engine/registration-notices'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 240

export async function GET(request: Request) {
  return handleRegistrationNotices(request)
}
