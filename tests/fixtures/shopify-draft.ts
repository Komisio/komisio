// Stateful HTTP fixture. Recording before simulating a dropped response
// exercises reconciliation against provider state independent of local state.
export function draftShop() {
  const events: string[] = []
  const uploads: Blob[] = []
  const media: {
    id: string
    alt: string
    status: string
    mediaContentType: string
    updatedAt?: string
    image: { url: string } | null
  }[] = []
  const variant = {
    id: 'gid://shopify/ProductVariant/2',
    sku: '',
    inventoryQuantity: 1,
    inventoryItem: { id: 'gid://shopify/InventoryItem/3', tracked: true },
  }
  const product = {
    id: 'gid://shopify/Product/1',
    status: 'DRAFT',
    marker: { value: '' },
    variants: { nodes: [variant] },
    media: { nodes: media, pageInfo: { hasNextPage: false } },
  }
  const flags = {
    loseUpload: false,
    loseProduct: false,
    rejectProduct: false,
    loseActivation: false,
    missing: false,
    foreign: false,
    wrongOrder: false,
    blockJob: false,
    failStage: false,
    rejectImage: false,
    processing: false,
    stale: () => {},
  }
  let order: string[] = []
  let polls = 0
  const json = (data: unknown) => Response.json({ data })
  const http: typeof fetch = async (_url, init) => {
    if (init?.body instanceof FormData) {
      events.push('upload')
      const file = init.body.get('file')
      if (!(file instanceof Blob) || file.type !== 'image/jpeg')
        throw new Error('Expected web copy')
      uploads.push(file)
      return new Response(null, { status: flags.failStage ? 500 : 201 })
    }
    const { query, variables: v } = JSON.parse(String(init?.body))
    if (query.includes('locations(first'))
      return json({
        locations: {
          edges: [
            {
              node: {
                id: 'gid://shopify/Location/1',
                name: 'Synthetic',
                isActive: true,
                fulfillsOnlineOrders: true,
              },
            },
          ],
        },
      })
    if (query.includes('productVariants(first'))
      return json({
        productVariants: {
          nodes: flags.foreign
            ? [
                {
                  ...variant,
                  sku: v.q.slice(4),
                  product: { id: product.id, variants: { nodes: [variant] } },
                },
              ]
            : [],
        },
      })
    if (query.includes('productSet(')) {
      events.push('create')
      if (flags.rejectProduct)
        return json({
          productSet: {
            product: null,
            userErrors: [{ field: null, message: 'Rejected' }],
          },
        })
      product.status = v.input.status
      product.marker.value = v.input.metafields[0].value
      variant.sku = v.input.variants[0].sku
      if (flags.loseProduct) throw new Error('Lost product response')
      return json({ productSet: { product, userErrors: [] } })
    }
    if (query.includes('ReadDraft')) {
      events.push('read')
      if (
        v.identifier.id !== product.id &&
        v.identifier.handle !== 'komisio-' + product.marker.value
      )
        return json({ productByIdentifier: null })
      return json({ productByIdentifier: product })
    }
    if (query.includes('stagedUploadsCreate(')) {
      events.push('stage')
      return json({
        stagedUploadsCreate: {
          stagedTargets: [
            {
              url: 'https://uploads.example/target',
              resourceUrl: 'https://uploads.example/tmp/1/abc',
              parameters: [],
            },
          ],
          userErrors: [],
        },
      })
    }
    if (query.includes('productCreateMedia(')) {
      events.push('attach')
      if (flags.rejectImage)
        return json({
          productCreateMedia: {
            media: [],
            mediaUserErrors: [{ message: 'rejected' }],
          },
        })
      const node = {
        id:
          'gid://shopify/MediaImage/' +
          events.filter((e) => e === 'attach').length,
        status: flags.processing ? 'PROCESSING' : 'READY',
        alt: v.media[0].alt,
        mediaContentType: 'IMAGE',
        updatedAt: 'initial',
        image: { url: 'https://images.example/file.jpg' },
      }
      if (!flags.missing) media.unshift(node)
      flags.stale()
      if (flags.loseUpload) {
        flags.loseUpload = false
        throw new Error('Lost upload response')
      }
      return json({
        productCreateMedia: { media: [node], mediaUserErrors: [] },
      })
    }
    if (query.includes('LabelDraft')) {
      events.push('label')
      for (const m of media)
        m.alt = v.media.find((a: { id: string }) => a.id === m.id).alt
      return json({ productUpdateMedia: { mediaUserErrors: [] } })
    }
    if (query.includes('OrderDraft')) {
      events.push('reorder')
      order = media.map((m) => m.id)
      for (const move of v.moves) {
        order.splice(order.indexOf(move.id), 1)
        order.splice(Number(move.newPosition), 0, move.id)
      }
      return json({
        productReorderMedia: {
          job: { id: 'gid://shopify/Job/1' },
          mediaUserErrors: [],
        },
      })
    }
    if (query.includes('DraftJob')) {
      const done = ++polls > 1 && !flags.blockJob
      events.push(done ? 'done' : 'poll')
      if (done && !flags.wrongOrder)
        media.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
      return json({ job: { done } })
    }
    if (query.includes('ActivateDraft')) {
      events.push('activate')
      if (Object.keys(v.product).sort().join() !== 'id,status')
        throw new Error('Unexpected product edit')
      product.status = v.product.status
      if (flags.loseActivation) throw new Error('Lost activation response')
      return json({ productUpdate: { product, userErrors: [] } })
    }
    if (query.includes('publishablePublish(')) {
      events.push('publish')
      return json({ publishablePublish: { userErrors: [] } })
    }
    throw new Error('Unexpected request')
  }
  return { http, events, uploads, product, variant, flags, media }
}
