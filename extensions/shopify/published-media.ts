import { z } from 'zod'
import { graphql } from './auth'

const node = z.object({
  id: z.string().min(1).max(200),
  status: z.string(),
  alt: z.string().nullable(),
  mediaContentType: z.string(),
  createdAt: z.string().min(1).optional(),
  updatedAt: z.string().min(1).optional(),
  image: z
    .object({ url: z.string().min(1) })
    .nullable()
    .optional(),
})
export type PublishedNode = z.infer<typeof node>

// Never interpret a partial page as evidence that a file is absent.
export async function publishedGallery(
  shop: string,
  token: string,
  id: string,
  http: typeof fetch,
) {
  const data = await graphql(
    shop,
    token,
    `
      query PublishedGallery($id: ID!) {
        product(id: $id) {
          id
          status
          marker: metafield(namespace: "komisio", key: "publication") {
            value
          }
          featuredMedia {
            id
          }
          media(first: 101, sortKey: POSITION) {
            nodes {
              id
              status
              alt
              mediaContentType
              ... on MediaImage {
                createdAt
                updatedAt
                image {
                  url
                }
              }
            }
            pageInfo {
              hasNextPage
            }
          }
        }
      }
    `,
    { id },
    http,
  )
  const { product } = z
    .object({
      product: z.object({
        id: z.literal(id),
        status: z.literal('ACTIVE'),
        marker: z.object({ value: z.string() }).nullable(),
        featuredMedia: z.object({ id: z.string() }),
        media: z.object({
          nodes: z.array(node).min(1).max(100),
          pageInfo: z.object({ hasNextPage: z.literal(false) }),
        }),
      }),
    })
    .parse(data)
  const nodes = product.media.nodes
  if (
    product.featuredMedia.id !== nodes[0].id ||
    new Set(nodes.map((n) => n.id)).size !== nodes.length ||
    nodes.some(
      (n) =>
        n.mediaContentType === 'IMAGE' &&
        (!n.createdAt ||
          !n.updatedAt ||
          !/^gid:\/\/shopify\/MediaImage\/[1-9]\d*$/.test(n.id)),
    )
  )
    throw new Error('SHOPIFY_MEDIA_REVIEW')
  return { nodes, marker: product.marker?.value ?? null }
}

// Unlink just one product. Never delete or replace the underlying file.
export async function detachPublishedImage(
  shop: string,
  token: string,
  product: string,
  id: string,
  http: typeof fetch,
) {
  const data = await graphql(
    shop,
    token,
    `
      mutation DetachPublishedImage($files: [FileUpdateInput!]!) {
        fileUpdate(files: $files) {
          files {
            id
          }
          userErrors {
            message
          }
        }
      }
    `,
    { files: [{ id, referencesToRemove: [product] }] },
    http,
  )
  const result = z
    .object({
      fileUpdate: z.object({
        files: z.array(z.object({ id: z.string() })).nullable(),
        userErrors: z.array(z.object({ message: z.string() })),
      }),
    })
    .parse(data).fileUpdate
  if (result.userErrors.length && !result.files?.length) return false
  if (
    result.userErrors.length ||
    result.files?.length !== 1 ||
    result.files[0].id !== id
  )
    throw new Error('SHOPIFY_MEDIA_PENDING')
  return true
}
