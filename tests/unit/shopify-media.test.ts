import type { SupabaseClient } from '@supabase/supabase-js'
import { randomUUID, createHash } from 'node:crypto'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import {
  approveShopifyMedia,
  readApprovedShopifyWebCopy,
  readShopifyMedia,
} from '../../lib/engine/shopify-media'
import { photoLimit } from '../../lib/media/reception-photo'

const tenantId = randomUUID(),
  itemId = randomUUID(),
  first = randomUUID(),
  second = randomUUID()
const context = {
  tenantId,
  itemId,
  connectionRevision: '9007199254740993',
  galleryRevision: 2,
  version: 0,
  productGid: null,
  legacy: { status: 'none' },
}
const requestId = randomUUID()
const input = {
  tenantId,
  itemId,
  expected: context,
  photoIds: [second, first],
  requestId,
}
const readInput = { tenantId, itemId, photoId: first, version: 1, requestId }
const photos = [first, second].map((id) => ({
  id,
  path: [tenantId, itemId, id + '.jpg'].join('/'),
  bucket: 'item-photos',
}))

async function fixture() {
  const bytes = await sharp({
    create: { width: 72, height: 94, channels: 3, background: '#428152' },
  })
    .withExif({
      IFD0: { ImageDescription: 'Private fixture' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '1/1 0/1 0/1' },
    })
    .jpeg()
    .toBuffer()
  const download = vi.fn(async () => ({
    data: new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }),
    error: null,
  }))
  const state = vi.fn<() => unknown>(() => ({ context, approved: null }))
  const save = vi.fn((p: Record<string, unknown>) => {
    const saved = {
      context: { ...context, version: 1 },
      approved: {
        requestId: p.p_request,
        version: 1,
        images: (p.p_images as object[]).map((link) => ({
          ...link,
          mediaGid: null,
        })),
      },
    }
    state.mockReturnValue(saved)
    return saved
  })
  const rpc = vi.fn(
    async (
      method: string,
      p: Record<string, unknown>,
    ): Promise<{ data: unknown; error: { message: string } | null }> => {
      switch (method) {
        case 'shopify_media_state':
          return { data: state(), error: null }
        case 'item_photo_state':
          return {
            data: [{ itemId, revision: 2, defaultPhotoId: first, photos }],
            error: null,
          }
        case 'approve_shopify_media':
          return { data: save(p), error: null }
        default:
          throw new Error('Unexpected operation')
      }
    },
  )
  const client = {
    rpc,
    storage: { from: () => ({ download }) },
  } as unknown as SupabaseClient
  return { client, save, download, state, bytes, rpc }
}
describe('Shopify image approval', () => {
  it('binds ordered copies to a precise version and reproduces a metadata-free JPEG', async () => {
    const { client, bytes, save, download } = await fixture()
    expect((await sharp(bytes).metadata()).exif).toBeDefined()
    const result = await approveShopifyMedia(client, input)
    expect(result.approved?.images.map((x) => x.photoId)).toEqual([
      second,
      first,
    ])
    expect(result.approved?.images.every((x) => x.mediaGid === null)).toBe(true)
    expect(download).toHaveBeenNthCalledWith(1, photos[1].path)
    expect(JSON.stringify(save.mock.calls)).not.toContain('.jpg')
    expect(JSON.stringify(result)).not.toContain('item-photos')
    await expect(
      readApprovedShopifyWebCopy(client, {
        ...readInput,
        requestId: randomUUID(),
      }),
    ).rejects.toThrow('SHOPIFY_MEDIA_CHANGED')
    const copy = await readApprovedShopifyWebCopy(client, readInput)
    const metadata = await sharp(copy).metadata()
    expect(metadata.format).toBe('jpeg')
    expect(metadata.exif).toBeUndefined()
    expect(metadata.xmp).toBeUndefined()
    expect(copy.includes('Private fixture')).toBe(false)
    expect(result.approved?.images[1].derivative).toEqual({
      format: 'jpeg-v1',
      bytes: copy.length,
      sha256: createHash('sha256').update(copy).digest('hex'),
    })
    expect(await approveShopifyMedia(client, input)).toEqual(result)
  })
  it('rejects stale approvals, foreign stores and unknown legacy ownership before reading originals', async () => {
    const { client, state, download, save } = await fixture()
    for (const change of [
      { tenantId: randomUUID() },
      { itemId: randomUUID() },
      { connectionRevision: '2' },
      { galleryRevision: 3 },
      { version: 1 },
      { productGid: 'gid://shopify/Product/5' },
    ]) {
      await expect(
        approveShopifyMedia(client, {
          ...input,
          expected: { ...context, ...change },
        }),
      ).rejects.toThrow('SHOPIFY_MEDIA_CHANGED')
    }
    state.mockReturnValue({
      context: { ...context, legacy: { status: 'review' } },
      approved: null,
    })
    await expect(approveShopifyMedia(client, input)).rejects.toThrow(
      'SHOPIFY_MEDIA_REVIEW',
    )
    expect(download).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })
  it('accepts no storage paths, manual identifiers, duplicates or missing photos', async () => {
    const { client, save } = await fixture()
    for (const change of [
      { photoIds: [] },
      { photoIds: [first, first] },
      { photoIds: Array.from({ length: 21 }, () => randomUUID()) },
      { path: 'private' },
      { mediaGid: 'gid://shopify/MediaImage/2' },
    ]) {
      await expect(
        approveShopifyMedia(client, { ...input, ...change }),
      ).rejects.toThrow('INVALID_INPUT')
    }
    await expect(
      approveShopifyMedia(client, { ...input, photoIds: [randomUUID()] }),
    ).rejects.toThrow('PHOTO_NOT_FOUND')
    expect(save).not.toHaveBeenCalled()
  })
  it('fails atomically on invalid size, type or an interrupted final download', async () => {
    const { client, download, save, bytes } = await fixture()
    for (const bad of [
      new Blob([new Uint8Array(photoLimit + 1)], { type: 'image/jpeg' }),
      new Blob(['not a photo'], { type: 'image/jpeg' }),
      new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
    ]) {
      download.mockResolvedValueOnce({ data: bad, error: null })
      await expect(approveShopifyMedia(client, input)).rejects.toThrow(
        'SHOPIFY_IMAGE_INVALID',
      )
    }
    download
      .mockResolvedValueOnce({
        data: new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }),
        error: null,
      })
      .mockRejectedValueOnce(new Error(photos[0].path))
    await expect(approveShopifyMedia(client, input)).rejects.toThrow(
      /^SHOPIFY_IMAGE_INVALID$/,
    )
    expect(save).not.toHaveBeenCalled()
  })
  it('holds a changed derivative or a connection replaced during a read', async () => {
    const { client, download, state } = await fixture()
    const saved = await approveShopifyMedia(client, input)
    const replacement = await sharp({
      create: { width: 40, height: 60, channels: 3, background: 'blue' },
    })
      .jpeg()
      .toBuffer()
    download.mockResolvedValueOnce({
      data: new Blob([new Uint8Array(replacement)], { type: 'image/jpeg' }),
      error: null,
    })
    await expect(readApprovedShopifyWebCopy(client, readInput)).rejects.toThrow(
      'SHOPIFY_MEDIA_CHANGED',
    )
    state.mockReturnValueOnce(saved).mockReturnValueOnce({
      ...saved,
      context: { ...saved.context, connectionRevision: '123' },
      approved: null,
    })
    await expect(readApprovedShopifyWebCopy(client, readInput)).rejects.toThrow(
      'SHOPIFY_MEDIA_CHANGED',
    )
  })
  it('rejects a media identifier without matching ownership evidence', async () => {
    const { client, state } = await fixture()
    const saved = await approveShopifyMedia(client, input)
    const images = saved.approved!.images.map((image) => ({
      ...image,
      mediaGid: 'gid://shopify/MediaImage/8',
    }))
    state.mockReturnValueOnce({
      ...saved,
      approved: { ...saved.approved, images },
    })
    await expect(readShopifyMedia(client, tenantId, itemId)).rejects.toThrow(
      'SHOPIFY_MEDIA_REVIEW',
    )
  })
  it('accepts a legacy PostgreSQL request identifier without RFC version bits', async () => {
    const { client } = await fixture()
    const legacy = 'aaaaaaaa-aaaa-0aaa-1aaa-aaaaaaaaaaaa'
    const request = { ...input, requestId: legacy.toUpperCase() }
    const result = await approveShopifyMedia(client, request)
    expect(await approveShopifyMedia(client, request)).toEqual(result)
    expect(
      (
        await readShopifyMedia(
          client,
          tenantId.toUpperCase(),
          itemId.toUpperCase(),
        )
      ).approved?.requestId,
    ).toBe(legacy)
    expect(
      await readApprovedShopifyWebCopy(client, {
        ...readInput,
        requestId: legacy.toUpperCase(),
      }),
    ).toBeDefined()
  })
  it('refuses mismatched backend results and redacts provider errors', async () => {
    const { client, rpc } = await fixture()
    rpc.mockResolvedValueOnce({
      data: { context: { ...context, tenantId: randomUUID() }, approved: null },
      error: null,
    })
    await expect(readShopifyMedia(client, tenantId, itemId)).rejects.toThrow(
      'SHOPIFY_MEDIA_CHANGED',
    )
    rpc.mockResolvedValueOnce({
      data: null,
      error: { message: photos[0].path },
    })
    await expect(readShopifyMedia(client, tenantId, itemId)).rejects.toThrow(
      /^SHOPIFY_MEDIA_UNCONFIRMED$/,
    )
  })
})
