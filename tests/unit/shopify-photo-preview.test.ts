import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  shopifyPhotoPreviewEnabled,
  shopifyPhotoPreviewScope,
} from '../../lib/platform/shopify-photo-preview'
import {
  discardPhotoDrafts,
  photoDraftKey,
  readPhotoDraft,
  movePhoto,
} from '../../lib/intake/shopify-photo-draft'
const a = 'a0000000-0000-4000-8000-000000000001'
const b = 'b0000000-0000-4000-8000-000000000002'
const owner = { id: a, role: 'owner' } as const
describe('Shopify preview rollout', () => {
  it('fails closed without an explicit well-formed list, even for an owner', () => {
    for (const input of [
      undefined,
      '',
      '*',
      'true',
      '  ',
      a.slice(2),
      a + ',*',
      a + ',',
      a + ' ' + b,
    ]) {
      expect(shopifyPhotoPreviewEnabled(owner, false, input)).toBe(false)
    }
  })
  it('uses the active store and never enables another store by association', () => {
    expect(shopifyPhotoPreviewEnabled(owner, false, a)).toBe(true)
    expect(shopifyPhotoPreviewEnabled({ ...owner, id: b }, false, a)).toBe(
      false,
    )
    expect(
      shopifyPhotoPreviewEnabled(
        { ...owner, role: 'admin' },
        false,
        b + ', ' + a.toUpperCase(),
      ),
    ).toBe(true)
    expect(shopifyPhotoPreviewEnabled(owner, false, undefined)).toBe(false)
  })
  it('excludes support, staff and read-only access', () => {
    expect(shopifyPhotoPreviewEnabled(owner, true, a)).toBe(false)
    for (const role of ['staff', 'readonly'] as const) {
      expect(shopifyPhotoPreviewEnabled({ id: a, role }, false, a)).toBe(false)
    }
  })
})
describe('Shopify photo draft', () => {
  const ids = ['one', 'two', 'three', 'four', 'five', 'six']
  it('never preselects the default image and ignores broken data', () => {
    for (const value of [
      null,
      '',
      '{',
      '{}',
      '"one"',
      JSON.stringify(Array(21).fill('one')),
      ' '.repeat(1025),
    ]) {
      expect(readPhotoDraft(value, ids)).toEqual([])
    }
  })
  it('keeps only available photos in the chosen order, without duplicates', () => {
    const draft = [
      'four',
      'three',
      'one',
      'five',
      'three',
      'removed',
      'https://invalid.example/',
      null,
      {},
    ]
    expect(readPhotoDraft(JSON.stringify(draft), ids)).toEqual([
      'four',
      'three',
      'one',
      'five',
    ])
    expect(readPhotoDraft(JSON.stringify(draft), ['five'])).toEqual(['five'])
  })
  it('supports all twenty photos in the gallery', () => {
    const all = Array.from(
      { length: 20 },
      (_, i) => a.slice(0, -2) + String(i).padStart(2, '0'),
    )
    expect(readPhotoDraft(JSON.stringify(all), all)).toEqual(all)
  })
  it('changes the cover, not the gallery, and rejects invalid moves', () => {
    const draft = ['four', 'three', 'one', 'five']
    const swapped = movePhoto(draft, 'three', 0)
    expect(swapped).toEqual(['three', 'four', 'one', 'five'])
    expect(movePhoto(swapped, 'three', 1)).toEqual(draft)
    expect(draft[0]).toBe('four')
    for (const to of [-1, 0.5, 4])
      expect(movePhoto(draft, 'one', to)).toBe(draft)
    expect(movePhoto(draft, 'unknown', 0)).toBe(draft)
  })
  it('scopes drafts separately to each store, person and item', () => {
    const keys = [
      photoDraftKey(a, 'user', 'item'),
      photoDraftKey(b, 'user', 'item'),
      photoDraftKey(a, 'other', 'item'),
      photoDraftKey(a, 'user', 'other'),
    ]
    expect(new Set(keys).size).toBe(4)
  })
})

describe('Authenticated preview scope', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })
  function context(user: string, session: string, subject = user) {
    return {
      user: { id: user },
      client: {
        auth: {
          getClaims: async () => ({
            data: { claims: { sub: subject, session_id: session } },
          }),
        },
      },
    } as Parameters<typeof shopifyPhotoPreviewScope>[0]
  }
  it('keeps a stable key only for the same verified login and role', async () => {
    vi.stubEnv('KOMISIO_SHOPIFY_PHOTO_PREVIEW_TENANTS', a)
    const scope = (user: string, session: string) =>
      shopifyPhotoPreviewScope(context(user, session), owner)
    const original = await scope('actor', 'first-login')
    expect(original).toBeTruthy()
    expect(original).not.toContain('first-login')
    expect(original).toBe(await scope('actor', 'first-login'))
    expect(original).not.toBe(await scope('actor', 'second-login'))
    expect(original).not.toBe(await scope('different', 'first-login'))
    expect(original).not.toBe(
      await shopifyPhotoPreviewScope(context('actor', 'first-login'), {
        id: a,
        role: 'admin',
      }),
    )
    expect(await scope('actor', '')).toBeNull()
    expect(
      await shopifyPhotoPreviewScope(context('actor', 'login', 'other'), owner),
    ).toBeNull()
    expect(
      await shopifyPhotoPreviewScope(context('actor', 'login'), {
        id: b,
        role: 'owner',
      }),
    ).toBeNull()
  })
  it('discards obsolete role and login drafts, then only its own keys on sign-out', () => {
    const current = photoDraftKey(a, 'current', 'first')
    const second = photoDraftKey(a, 'current', 'second')
    const other = photoDraftKey(b, 'other', 'first')
    const stale = photoDraftKey(a, 'old', 'first')
    const keys = [current, stale, second, other, 'unrelated']
    vi.stubGlobal('sessionStorage', {
      get length() {
        return keys.length
      },
      key: (i: number) => keys[i],
      removeItem: (key: string) => keys.splice(keys.indexOf(key), 1),
    })
    discardPhotoDrafts(a, 'current')
    expect(keys).toEqual([current, second, other, 'unrelated'])
    discardPhotoDrafts(a)
    expect(keys).toEqual([other, 'unrelated'])
    discardPhotoDrafts()
    expect(keys).toEqual(['unrelated'])
  })
})
