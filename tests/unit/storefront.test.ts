import { randomUUID } from 'node:crypto'
import { describe, it, expect, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  applyUpdates,
  fieldValue,
  storefrontCommand,
  storefrontState,
  storefrontValue,
  validField,
  fieldLimits,
  type StorefrontField,
} from '../../lib/engine/storefront-types'
import { readStorefront, saveStorefront } from '../../lib/engine/storefront'
import { locales } from '../../lib/i18n'

const tenantId = randomUUID(),
  itemId = randomUUID(),
  photo = randomUUID()
const activation = randomUUID()
const command = {
  activation,
  tenantId,
  itemId,
  requestId: randomUUID(),
  expected: 4,
  gallery: 2,
  changes: { de: { title: 'Kleid' } },
}
const state = {
  activation,
  version: 4,
  galleryRevision: 2,
  documents: {},
  fallback: 'sv',
  photoIds: [photo],
}

describe('Storefront translations', () => {
  it('distinguishes omitted fields, clearing and explicit inheritance without mutating earlier versions', () => {
    const base = {
      sv: { title: 'Klänning', material: 'Ull' },
      de: { title: 'Kleid' },
    }
    const first = applyUpdates(base, { de: { material: null } })
    expect(storefrontValue(first, 'de', 'sv', 'title')).toBe('Kleid')
    expect(storefrontValue(first, 'de', 'sv', 'material')).toBeNull()
    expect(storefrontValue(first, 'de', 'sv', 'size')).toBeUndefined()
    const second = applyUpdates(first, {
      de: { material: { inherit: true }, title: { inherit: true } },
    })
    expect(storefrontValue(second, 'de', 'sv', 'material')).toBe('Ull')
    expect(storefrontValue(second, 'de', 'sv', 'title')).toBe('Klänning')
    expect(first.de?.material).toBeNull()
    expect(base.de.title).toBe('Kleid')
  })
  it('supports all interface languages, the complete document and photo-specific text', () => {
    const doc = {
      title: 'Dress',
      description: 'Wool\nBlue',
      brand: 'Synthetic',
      size: 'M',
      condition: 'Good',
      material: 'Wool',
      tags: ['blue', 'wool'],
      seoTitle: 'Blue dress',
      seoDescription: 'Wool dress',
      ['alt:' + photo]: 'Front view',
    }
    for (const language of locales) {
      const changes = { [language]: doc }
      expect(storefrontCommand.parse({ ...command, changes }).changes).toEqual(
        changes,
      )
      expect(
        storefrontState.parse({
          ...state,
          fallback: language,
          documents: changes,
        }).documents,
      ).toEqual(changes)
    }
    expect(fieldValue('tags', 'blue, wool')).toEqual(['blue', 'wool'])
    expect(fieldValue('title', '  ')).toBeNull()
  })
  it('counts supplementary code points once and isolates incompatible drafts', async () => {
    const documents = {
      de: { seoTitle: '😀'.repeat(70), tags: ['😀'.repeat(60)] },
    }
    expect(storefrontState.parse({ ...state, documents }).documents).toEqual(
      documents,
    )
    expect(validField('seoTitle', '😀'.repeat(71))).toBe(false)
    expect(validField('tags', ['😀'.repeat(61)])).toBe(false)
    const client = {
      rpc: async () => ({ data: { ...state, activation: null } }),
    } as unknown as SupabaseClient
    expect(await readStorefront(client, tenantId, itemId)).toBeNull()
  })
  it('validates length limits and plain text', () => {
    for (const [key, n] of Object.entries(fieldLimits)) {
      if (key === 'tags') continue
      expect(validField(key as StorefrontField, 'ö'.repeat(n))).toBe(true)
      expect(validField(key as StorefrontField, 'ö'.repeat(n + 1))).toBe(false)
    }
    expect(validField(`alt:${photo}`, 'x'.repeat(251))).toBe(false)
    for (const v of ['<i>Text</i>', '\u202e', '\u0001', 'a\nb', '  '])
      expect(validField('brand', v)).toBe(false)
  })
  it.each([
    { price: 10 },
    { title: [] },
    { tags: 'blue' },
    { tags: ['Blue', 'blue'] },
    { tags: ['a,b'] },
    { tags: Array.from({ length: 21 }, (_, i) => 't' + i) },
    { material: '<tag>' },
    { title: { inherit: false } },
    { 'alt:invalid': 'X' },
  ])('rejects invalid fields %#', (fields) => {
    expect(
      storefrontCommand.safeParse({ ...command, changes: { de: fields } })
        .success,
    ).toBe(false)
  })
  it('keeps the existing page available when the rollout is disabled or not installed', async () => {
    for (const error of [null, { code: 'PGRST202' }]) {
      const client = {
        rpc: async () => ({ data: null, error }),
      } as unknown as SupabaseClient
      expect(await readStorefront(client, tenantId, itemId)).toBeNull()
    }
  })
  it('calls only the draft operation with the exact two revisions and checks the receipt', async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: 5 })
      .mockResolvedValueOnce({ data: 4 })
    const client = { rpc } as unknown as SupabaseClient
    expect(await saveStorefront(client, command)).toEqual({
      requestId: command.requestId,
      version: 5,
    })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('save_storefront_draft', {
      p_tenant: tenantId,
      p_item: itemId,
      p_request: command.requestId,
      p_activation: activation,
      p_expected: 4,
      p_gallery: 2,
      p_changes: command.changes,
    })
    await expect(saveStorefront(client, command)).rejects.toThrow(
      'STOREFRONT_UNCONFIRMED',
    )
  })
})

const platform = vi.hoisted(() => vi.fn())
vi.mock('../../lib/platform/context', () => ({ platformContext: platform }))

describe('Storefront route', () => {
  it('checks origin, MFA, active store, support access, role and item before saving', async () => {
    const { POST } = await import('../../app/api/items/[id]/storefront/route')
    const origin = 'https://app.example'
    const rpc = vi.fn().mockResolvedValue({ data: 5 })
    const context = {
      user: { email_confirmed_at: 'confirmed', app_metadata: {} },
      client: { rpc },
      active: { id: tenantId, role: 'owner' },
    }
    const send = (id = itemId, from = origin) =>
      POST(
        new Request(origin + '/api/items/' + id + '/storefront', {
          method: 'POST',
          headers: { origin: from },
          body: JSON.stringify(command),
        }),
        { params: Promise.resolve({ id }) },
      )
    try {
      vi.stubEnv('NEXT_PUBLIC_APP_URL', origin)
      vi.stubEnv('KOMISIO_INTAKE_ENABLED', 'true')
      expect((await send(itemId, 'https://foreign.example')).status).toBe(403)
      platform.mockResolvedValue({ ...context, mfaRequired: true })
      expect((await send()).status).toBe(401)
      platform.mockResolvedValue({ ...context, support: {} })
      expect((await send()).status).toBe(403)
      for (const role of ['staff', 'readonly']) {
        platform.mockResolvedValue({
          ...context,
          active: { id: tenantId, role },
        })
        expect((await send()).status).toBe(403)
      }
      platform.mockResolvedValue({
        ...context,
        active: { id: randomUUID(), role: 'admin' },
      })
      expect((await send()).status).toBe(409)
      platform.mockResolvedValue(context)
      expect((await send(randomUUID())).status).toBe(400)
      expect(rpc).not.toHaveBeenCalled()
      expect((await send()).status).toBe(200)
      rpc.mockResolvedValue({ error: { message: 'STOREFRONT_CHANGED' } })
      expect((await send()).status).toBe(409)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
