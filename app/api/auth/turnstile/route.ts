import { verifyChallenge } from '@/lib/platform/auth-turnstile'
export const runtime = 'nodejs'
export function POST(request: Request) {
  return verifyChallenge(request)
}
