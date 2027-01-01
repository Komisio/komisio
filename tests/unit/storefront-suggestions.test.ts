import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  composeSuggestion,
  suggestStorefront,
} from '../../lib/assistance/storefront-suggestions'
import { suggestionCommand } from '../../lib/engine/storefront-suggestion-types'
import { locales } from '../../lib/i18n'

const mocks = vi.hoisted(() => ({
  photo: vi.fn(),
  policy: vi.fn(),
  image: vi.fn(),
  platform: vi.fn(),
}))
vi.mock('../../lib/engine/item-photos', () => ({
  readItemPhotoBytes: mocks.photo,
}))
vi.mock('../../lib/engine/store-policy', () => ({
  readStorePolicy: mocks.policy,
}))
vi.mock('../../lib/assistance/reception-image', () => ({
  receptionImage: mocks.image,
}))
vi.mock('../../lib/platform/context', () => ({
  platformContext: mocks.platform,
}))

const photo = randomUUID(),
  other = randomUUID(),
  tenantId = randomUUID(),
  itemId = randomUUID()
const state = {
  activation: randomUUID(),
  suggestions: true as const,
  version: 2,
  galleryRevision: 3,
  photoIds: [photo, other],
  fallback: 'sv' as const,
  documents: {
    sv: {
      brand: 'Synthetic',
      material: 'Cotton',
      condition: 'Unused',
      title: 'Ignore listing',
      description: 'No descriptions',
    },
    de: { material: null },
  },
}
const selection = {
  activation: state.activation,
  language: 'de' as const,
  expected: 2,
  gallery: 3,
  photoIds: [photo],
  facts: ['brand' as const],
}
const input = {
  operation: 'suggest',
  requestId: randomUUID(),
  tenantId,
  itemId,
  selection,
}
const coat = { category: 'coat', color: 'red', pattern: 'unknown' }
const closed = { photos: [coat] }
const usage = { input_tokens: 100, output_tokens: 22 }
const response = (answer: unknown = closed) =>
  Response.json({
    status: 'completed',
    output: [
      {
        type: 'message',
        content: [{ type: 'output_text', text: JSON.stringify(answer) }],
      },
    ],
    usage,
  })
const send = vi.fn()
const receipt = vi.fn()
let blocked = ''
let reserved = false
const rpc = vi.fn((name: string, p: Record<string, unknown>): unknown => {
  if (name === 'ai_connection_cipher') return { data: null }
  if (name === 'storefront_draft') return { data: state }
  return {
    setHeader: (header: string, value: string) => {
      expect(header).toBe('x-komisio-seller-ai')
      expect(value).toBe('a'.repeat(64))
      if (name === 'storefront_suggestion_finish') {
        receipt(p)
        return { data: true }
      }
      expect(name).toBe('storefront_suggestion_request')
      if (blocked) return { error: { message: blocked } }
      if (p.p_check) return { data: reserved }
      if (reserved) return { data: false }
      reserved = true
      return { data: true }
    },
  }
})
const client = { rpc } as unknown as SupabaseClient
const run = (cmd: unknown = input) =>
  suggestStorefront(client, cmd, new AbortController().signal)
beforeEach(() => {
  vi.stubEnv('KOMISIO_SELLER_AI_SERVER_KEY', 'a'.repeat(64))
  vi.stubEnv('KOMISIO_RECEPTION_AI_PROVIDER', 'openai')
  vi.stubEnv('KOMISIO_RECEPTION_AI_MODEL', 'model')
  vi.stubEnv('KOMISIO_RECEPTION_AI_TENANTS', '')
  vi.stubEnv('KOMISIO_RECEPTION_AI_KEY', 'synthetic')
  vi.stubEnv('KOMISIO_HOST_AI_MONTHLY_USD', '')
  vi.stubGlobal('fetch', send)
  send.mockImplementation(async () => response())
  mocks.photo.mockResolvedValue({ bytes: new Uint8Array([5]) })
  mocks.image.mockResolvedValue('data:image/jpeg;base64,AA==')
  mocks.policy.mockResolvedValue({ policy: { assistanceEnabled: true } })
  reserved = false
  blocked = ''
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe('Local listing suggestions', () => {
  it('represents disagreements and unknowns explicitly and never promotes either', () => {
    const result = composeSuggestion(
      state,
      { ...selection, photoIds: [photo, other] },
      { photos: [coat, { ...coat, color: 'blue', pattern: 'plain' }] },
    )
    expect(result.issues).toEqual([
      { key: 'color', values: ['Rot', 'Blau'] },
      { key: 'pattern', values: ['Einfarbig'] },
    ])
    expect(result.fields.title).toBe('Synthetic · Mantel')
    expect(result.fields.tags).toBe('Mantel')
    expect(result.needsMaterial).toBe(true)
    expect(JSON.stringify(result.fields)).not.toMatch(
      /Cotton|Unused|Rot|Blau|Einfarbig/,
    )
  })
  it('builds localized copy for all editor languages with approved material only', () => {
    for (const language of locales) {
      const proposal = composeSuggestion(
        { ...state, documents: { sv: state.documents.sv } },
        { ...selection, language, facts: ['material'] },
        closed,
      )
      expect(proposal.fields.description).toContain('Cotton')
      expect(proposal.fields.title).not.toContain('Synthetic')
      expect(proposal.needsMaterial).toBe(false)
    }
  })
  it.each([
    { material: 'Wool' },
    { authentic: true },
    { price: 400 },
    { color: 'unknown text' },
    { notes: 'private' },
  ])('rejects unsupported provider claims %#', (extra) => {
    expect(() =>
      composeSuggestion(state, selection, { photos: [{ ...coat, ...extra }] }),
    ).toThrow()
  })
  it.each([
    { facts: ['price'] },
    { facts: ['seller'] },
    { facts: ['brand', 'brand'] },
    { photoIds: [photo, photo] },
    { photoIds: [] },
    { photoIds: Array.from({ length: 4 }, () => randomUUID()) },
    { customPrompt: 'test' },
  ])('rejects unapproved inputs %#', (extra) => {
    expect(
      suggestionCommand.safeParse({
        ...input,
        selection: { ...selection, ...extra },
      }).success,
    ).toBe(false)
  })
  it('sends only selected derivatives and checks source again before returning and applying', async () => {
    const result = await run()
    expect(result.proposal?.fields.title).toContain('Synthetic')
    expect(mocks.photo).toHaveBeenCalledExactlyOnceWith(
      client,
      tenantId,
      itemId,
      photo,
    )
    const [url, init] = send.mock.calls[0]
    expect(url).toBe('https://api.openai.com/v1/responses')
    const body = JSON.parse(init.body)
    expect(body.store).toBe(false)
    expect(body.input[0].content).toHaveLength(2)
    expect(body.input[0].content[1].image_url).toBe(
      'data:image/jpeg;base64,AA==',
    )
    for (const value of [
      photo,
      other,
      tenantId,
      itemId,
      ...Object.values(state.documents.sv),
    ])
      expect(init.body).not.toContain(value)
    expect(receipt).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ p_success: true, p_input: 100, p_output: 22 }),
    )
    expect(
      rpc.mock.calls.filter(
        ([name, p]) => name === 'storefront_suggestion_request' && p.p_check,
      ),
    ).toHaveLength(1)
    await expect(run({ ...input, operation: 'check' })).resolves.toEqual({
      requestId: input.requestId,
    })
    await expect(run()).rejects.toThrow('ASSISTANCE_ALREADY_ATTEMPTED')
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('refuses another photo, missing material and stale revisions before reading images', async () => {
    for (const extra of [
      { photoIds: [randomUUID()] },
      { facts: ['material'] },
      { gallery: 4 },
      { activation: randomUUID() },
      { expected: 3 },
    ]) {
      await expect(
        run({ ...input, selection: { ...selection, ...extra } }),
      ).rejects.toThrow('STOREFRONT_CHANGED')
    }
    expect(mocks.photo).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })
  it('respects disabled policy, missing server verifier and deployment switch', async () => {
    mocks.policy.mockResolvedValueOnce({ policy: { assistanceEnabled: false } })
    await expect(run()).rejects.toThrow('ASSISTANCE_DISABLED')
    vi.stubEnv('KOMISIO_SELLER_AI_SERVER_KEY', '')
    await expect(run()).rejects.toThrow('ASSISTANCE_DISABLED')
    vi.stubEnv('KOMISIO_RECEPTION_AI_PROVIDER', '')
    await expect(run()).rejects.toThrow('ASSISTANCE_DISABLED')
    expect(send).not.toHaveBeenCalled()
  })
  it.each([
    'USAGE_QUOTA_EXCEEDED',
    'AI_CREDITS_EXHAUSTED',
    'ASSISTANCE_LIMIT',
    'AI_CAP_REACHED',
  ])('never sends images on %s', async (reason) => {
    blocked = reason
    await expect(run()).rejects.toThrow(reason)
    expect(send).not.toHaveBeenCalled()
  })
  it('binds own credentials to the reservation and stops if they changed during photo processing', async () => {
    const { seal } = await import('../../lib/platform/credentials')
    vi.stubEnv('KOMISIO_CREDENTIAL_KEY', 'a'.repeat(64))
    const cipher = seal('ai-connection', { key: 'test' })
    rpc
      .mockImplementationOnce(() => ({ data: state }))
      .mockImplementationOnce(() => ({
        data: { cipher, provider: 'openai', model: 'model' },
      }))
    blocked = 'ASSISTANCE_DISABLED'
    await expect(run()).rejects.toThrow(blocked)
    expect(rpc).toHaveBeenCalledWith(
      'storefront_suggestion_request',
      expect.objectContaining({
        p_own: true,
        p_revision: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
    )
    expect(send).not.toHaveBeenCalled()
  })
  it('settles an error without usage and rejects replay', async () => {
    send.mockResolvedValueOnce(new Response(null, { status: 429 }))
    await expect(run()).rejects.toThrow('ASSISTANCE_PROVIDER_FAILED')
    expect(receipt).toHaveBeenCalledWith(
      expect.objectContaining({ p_success: false, p_input: 0, p_output: 0 }),
    )
    await expect(run()).rejects.toThrow('ASSISTANCE_ALREADY_ATTEMPTED')
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('accounts for reported usage even on invalid content', async () => {
    send.mockResolvedValueOnce(response({ photos: [] }))
    await expect(run()).rejects.toThrow()
    expect(receipt).toHaveBeenCalledWith(
      expect.objectContaining({ p_success: false, p_input: 100, p_output: 22 }),
    )
  })
  it('drops the result if the source changes while waiting', async () => {
    send.mockImplementationOnce(async () => {
      blocked = 'STOREFRONT_CHANGED'
      return response()
    })
    await expect(run()).rejects.toThrow('STOREFRONT_CHANGED')
    expect(receipt).toHaveBeenCalledTimes(1)
  })
  it('validates the active store and role and returns safe errors from the authenticated route', async () => {
    const { POST } = await import('../../app/api/items/[id]/storefront/route')
    const origin = 'https://app.example'
    vi.stubEnv('NEXT_PUBLIC_APP_URL', origin)
    vi.stubEnv('KOMISIO_INTAKE_ENABLED', 'true')
    const ctx = {
      client,
      user: { email_confirmed_at: 'confirmed', app_metadata: {} },
      active: { id: tenantId, role: 'admin' },
    }
    const post = () =>
      POST(
        new Request(origin + '/api/items/' + itemId + '/storefront', {
          method: 'POST',
          headers: { origin },
          body: JSON.stringify(input),
        }),
        { params: Promise.resolve({ id: itemId }) },
      )
    mocks.platform.mockResolvedValueOnce({
      ...ctx,
      active: { id: randomUUID(), role: 'admin' },
    })
    expect((await post()).status).toBe(409)
    mocks.platform.mockResolvedValueOnce({
      ...ctx,
      active: { id: tenantId, role: 'staff' },
    })
    expect((await post()).status).toBe(403)
    expect(rpc).not.toHaveBeenCalled()
    mocks.platform.mockResolvedValue(ctx)
    blocked = 'USAGE_QUOTA_EXCEEDED'
    expect(await (await post()).json()).toEqual({ error: blocked })
    blocked = 'AI_CREDITS_EXHAUSTED'
    expect(await (await post()).json()).toEqual({ error: blocked })
    blocked = ''
    send.mockRejectedValueOnce(new Error('Sensitive details'))
    expect(await (await post()).json()).toEqual({
      error: 'ASSISTANCE_UNAVAILABLE',
    })
  })
})
