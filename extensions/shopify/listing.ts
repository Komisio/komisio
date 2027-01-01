import { z } from 'zod'
import { graphql } from './auth'

const meta = z
  .object({
    value: z.string(),
    type: z.string(),
    compareDigest: z.string().min(1),
  })
  .nullable()
const product = z.object({
  id: z.string(),
  status: z.literal('ACTIVE'),
  updatedAt: z.string().min(1),
  marker: z.object({ value: z.string() }),
  variants: z.object({
    nodes: z.array(z.object({ id: z.string(), sku: z.string() })).length(1),
  }),
  title: z.string(),
  descriptionHtml: z.string(),
  vendor: z.string(),
  tags: z.array(z.string()),
  seo: z.object({
    title: z.string().nullable(),
    description: z.string().nullable(),
  }),
  size: meta,
  material: meta,
  condition: meta,
})
export type ListingProduct = z.infer<typeof product>
const query = `query ListingFields($id:ID!){
 product(id:$id) {
  id status updatedAt title descriptionHtml vendor tags seo {title description}
  marker:metafield(namespace:"komisio",key:"publication"){value}
  variants(first:2){nodes{id sku}}
  size:metafield(namespace:"komisio",key:"listing_size"){value type compareDigest}
  condition:metafield(namespace:"komisio",key:"listing_condition"){value type compareDigest}
  material:metafield(namespace:"komisio",key:"listing_material"){value type compareDigest}
 }
}`
const errors = z.array(z.object({ message: z.string() })).length(0)
type Field =
  | 'title'
  | 'description'
  | 'brand'
  | 'tags'
  | 'size'
  | 'material'
  | 'condition'
  | 'seoTitle'
  | 'seoDescription'
export class ListingAttributeRefused extends Error {}
export function listingApi(shop: string, token: string, http: typeof fetch) {
  const send = (q: string, variables: Record<string, unknown>) =>
    graphql(shop, token, q, variables, http)
  return {
    async read(id: string) {
      const data = z
        .object({ product: product.nullable() })
        .parse(await send(query, { id }))
      if (!data.product) throw new Error('SHOPIFY_LISTING_MISSING')
      return data.product
    },
    async write(
      before: ListingProduct,
      field: Field,
      value: string | string[],
    ) {
      const id = before.id
      if (field === 'tags') {
        // Never replace a remote tag list. Only send additions.
        const result = await send(
          `mutation AddListingTags($id:ID!,$tags:[String!]!){
       tagsAdd(id:$id,tags:$tags){node{id} userErrors{message}}
    }`,
          { id, tags: z.array(z.string()).min(1).parse(value) },
        )
        z.object({
          tagsAdd: z.object({
            node: z.object({ id: z.literal(id) }),
            userErrors: errors,
          }),
        }).parse(result)
        return
      }
      const text = z.string().parse(value)
      if (field === 'size' || field === 'condition' || field === 'material') {
        const key = 'listing_' + field
        const result = await send(
          `mutation SetListingAttribute($input:[MetafieldsSetInput!]!){
      metafieldsSet(metafields:$input){metafields{namespace key} userErrors{message}}
    }`,
          {
            input: [
              {
                ownerId: id,
                namespace: 'komisio',
                key,
                type: 'single_line_text_field',
                value: text,
                compareDigest: before[field]?.compareDigest ?? null,
              },
            ],
          },
        )
        // An explicit user error from this atomic mutation proves no write occurred.
        if (
          z
            .object({
              metafieldsSet: z.object({
                userErrors: z.array(z.object({ message: z.string() })).min(1),
              }),
            })
            .safeParse(result).success
        )
          throw new ListingAttributeRefused()
        z.object({
          metafieldsSet: z.object({
            metafields: z
              .array(
                z.object({
                  namespace: z.literal('komisio'),
                  key: z.literal(key),
                }),
              )
              .length(1),
            userErrors: errors,
          }),
        }).parse(result)
        return
      }
      // Shopify replaces the SEO object. Retain the other value from
      // the immediately preceding, verified read, never a draft fallback.
      const patch =
        field === 'seoTitle'
          ? { seo: { ...before.seo, title: text } }
          : field === 'seoDescription'
            ? { seo: { ...before.seo, description: text } }
            : field === 'description'
              ? { descriptionHtml: text }
              : field === 'brand'
                ? { vendor: text }
                : { title: text }
      const result = await send(
        `mutation UpdateListingField($product:ProductUpdateInput!){
      productUpdate(product:$product){product{id} userErrors{message}}
   }`,
        { product: { id, ...patch } },
      )
      z.object({
        productUpdate: z.object({
          product: z.object({ id: z.literal(id) }),
          userErrors: errors,
        }),
      }).parse(result)
    },
  }
}
