import { expect, it } from 'vitest'
import { nearStore, destination } from '@/lib/assistance/finds'
import { GET } from '@/app/api/v1/finds/route'
const now = Date.now(),
  stamp = new Date(now).toISOString()
const store = { latitude: 59.3, longitude: 18.1 }
const position = {
  ...store,
  mocked: false as const,
  accuracy: 20,
  timestamp: now,
}
it('checks uncertainty, clock, distance and mock flags on public capture', () => {
  expect(nearStore(position, store, stamp, now)).toBe(true)
  expect(nearStore({ ...position, latitude: 59.3006 }, store, stamp, now)).toBe(
    true,
  )
  // Ramgatan 1 and the previous Ramgatan 5 pin are about 260 m apart.
  const myrorna = { latitude: 59.384552, longitude: 13.479332 }
  expect(
    nearStore(
      { ...position, latitude: 59.386861, longitude: 13.480202, accuracy: 175 },
      myrorna,
      stamp,
      now,
    ),
  ).toBe(true)
  for (const distance of [75, 250, 999, 1001, 1200]) {
    const latitude = store.latitude + ((distance / 6371000) * 180) / Math.PI
    expect(
      nearStore({ ...position, latitude, accuracy: 1000 }, store, stamp, now),
    ).toBe(distance <= 1000)
  }
  expect(nearStore(position, store, 'invalid', now)).toBe(false)
  for (const diff of [
    { accuracy: 1001 },
    { timestamp: now - 60001 },
    { timestamp: now + 11000 },
    { latitude: 59.31 },
    { longitude: 20 },
    { latitude: 59.3006, accuracy: 0 },
  ]) {
    expect(nearStore({ ...position, ...diff }, store, stamp, now)).toBe(false)
  }
  expect(
    nearStore(position, store, new Date(now - 91000).toISOString(), now),
  ).toBe(false)
  const find = {
    storeId: crypto.randomUUID(),
    consent: 'public-preview-v1',
    observedAt: stamp,
  }
  expect(destination.safeParse(find).success).toBe(false)
  expect(
    destination.safeParse({ ...find, location: { ...position, mocked: true } })
      .success,
  ).toBe(false)
  expect(destination.safeParse({ ...find, location: position }).success).toBe(
    true,
  )
  expect(
    destination.safeParse({
      ...find,
      consent: 'private-preview-v1',
      location: position,
    }).success,
  ).toBe(false)
})
it('rejects invalid public image lookups without database access', async () => {
  for (const bad of ['image=1', 'id=not-an-id', 'slug=test', 'owner=x']) {
    const r = await GET(new Request('https://example.test/api/v1/finds?' + bad))
    expect(r.status).toBe(400)
  }
})
