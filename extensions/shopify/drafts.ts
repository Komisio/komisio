import { z } from 'zod'
import { graphql } from './auth'

const product = z.object({
  id: z.string().regex(/^gid:\/\/shopify\/Product\/[1-9]\d*$/),
  status: z.enum(['DRAFT', 'ACTIVE']),
  marker: z.object({ value: z.string() }).nullable(),
  variants: z.object({
    nodes: z
      .array(
        z.object({
          id: z.string(),
          sku: z.string().nullable(),
          inventoryQuantity: z.number().int().nullable(),
          inventoryItem: z.object({ id: z.string(), tracked: z.boolean() }),
        }),
      )
      .length(1),
  }),
  media: z.object({
    nodes: z
      .array(
        z.object({
          id: z.string().regex(/^gid:\/\/shopify\/MediaImage\/[1-9]\d*$/),
          alt: z.string().nullable(),
          status: z.string(),
          mediaContentType: z.literal('IMAGE'),
          updatedAt: z.string().min(1),
          image: z.object({ url: z.string().min(1) }).nullable(),
        }),
      )
      .max(20),
    pageInfo: z.object({ hasNextPage: z.literal(false) }),
  }),
})
export type DraftProduct = z.infer<typeof product>

const read = `query ReadDraft($identifier:ProductIdentifierInput!){
  productByIdentifier(identifier:$identifier) {
    id status marker:metafield(namespace:"komisio",key:"publication"){value}
    variants(first:2){nodes{id sku inventoryQuantity inventoryItem{id tracked}}}
    media(first:21,sortKey:POSITION){
      nodes{id alt status mediaContentType ... on MediaImage{updatedAt image{url}}}
      pageInfo{hasNextPage}
    }
  }
}`
const errors = z.array(z.object({ message: z.string() })).length(0)
export function draftApi(shop: string, token: string, http: typeof fetch) {
  const send = (query: string, variables: Record<string, unknown>) =>
    graphql(shop, token, query, variables, http)
  return {
    async read(marker: string, id: string | null) {
      const data = await send(read, {
        identifier: id ? { id } : { handle: 'komisio-' + marker },
      })
      return z.object({ productByIdentifier: product.nullable() }).parse(data)
        .productByIdentifier
    },
    async updateLabels(id: string, media: { id: string; alt: string }[]) {
      const data = await send(
        `mutation LabelDraft($id:ID!,$media:[UpdateMediaInput!]!){
       productUpdateMedia(productId:$id,media:$media){mediaUserErrors{message}}
    }`,
        { id, media },
      )
      z.object({
        productUpdateMedia: z.object({ mediaUserErrors: errors }),
      }).parse(data)
    },
    async reorder(id: string, order: string[], existing: string[]) {
      const current = [...existing]
      const moves = order.flatMap((gid, i) => {
        if (current[i] === gid) return []
        current.splice(current.indexOf(gid), 1)
        current.splice(i, 0, gid)
        return [{ id: gid, newPosition: String(i) }]
      })
      const data = await send(
        `mutation OrderDraft($id:ID!,$moves:[MoveInput!]!){
      productReorderMedia(id:$id,moves:$moves){job{id} mediaUserErrors{message}}
    }`,
        { id, moves },
      )
      return z
        .object({
          productReorderMedia: z.object({
            job: z.object({ id: z.string().min(1) }),
            mediaUserErrors: errors,
          }),
        })
        .parse(data).productReorderMedia.job.id
    },
    async done(id: string) {
      const data = await send('query DraftJob($id:ID!){job(id:$id){done}}', {
        id,
      })
      return z.object({ job: z.object({ done: z.boolean() }) }).parse(data).job
        .done
    },
    async activate(id: string) {
      const data = await send(
        `mutation ActivateDraft($product:ProductUpdateInput!){
     productUpdate(product:$product){product{id status} userErrors{message}}
    }`,
        { product: { id, status: 'ACTIVE' } },
      )
      z.object({
        productUpdate: z.object({
          product: z.object({ id: z.literal(id), status: z.literal('ACTIVE') }),
          userErrors: errors,
        }),
      }).parse(data)
    },
  }
}
