import { expect, it, vi } from 'vitest'
import Landing from '../../app/auth/landing/page'
import { safeNext } from '../../lib/platform/validation'

vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(path)
  },
}))
vi.mock('../../lib/platform/context', () => ({
  platformContext: async () => ({
    mfaRequired: true,
    user: { email_confirmed_at: 'confirmed' },
  }),
}))
const queue = '/intake/sellers/registrations'
it('preserves only the exact queue through MFA', async () => {
  expect(safeNext(queue)).toBe(queue)
  for (const value of [
    queue + '?store=other',
    queue + '#fragment',
    queue + '/other',
    '//example.test' + queue,
  ])
    expect(safeNext(value)).toBe('/')
  await expect(
    Landing({ searchParams: Promise.resolve({ next: queue }) }),
  ).rejects.toThrow('/mfa?next=' + encodeURIComponent(queue))
})
