import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'
export const saleSearchRows = z
  .array(
    z.object({
      id: z.guid(),
      title: z.string(),
      vatScope: z
        .enum(['vatModeConsignmentPrivate', 'vatModeStoreOwned'])
        .optional(),
      priceOre: z.string().regex(/^\d+$/),
    }),
  )
  .max(21)
export type SaleSearchItem = z.infer<typeof saleSearchRows>[number]
export async function searchSaleItems(
  client: SupabaseClient,
  tenant: string,
  query: string,
) {
  const result = await client.rpc('sale_item_search', {
    p_tenant: z.uuid().parse(tenant),
    p_query: z.string().trim().min(2).max(120).parse(query),
  })
  if (result.error) throw new Error('SEARCH_FAILED')
  const items = saleSearchRows.parse(result.data)
  if (!items.length) return items
  // Only expose the applicable setting. Line amounts and the final decision stay in the engine.
  const facts = await client
    .from('items')
    .select('id,ownership,basis:terms->>commissionBasis')
    .eq('tenant_id', tenant)
    .in(
      'id',
      items.map((i) => i.id),
    )
  if (facts.error) return items
  return items.map((item) => {
    const row = facts.data.find((r) => r.id === item.id)
    return { ...item, vatScope: saleVatScope(row?.ownership, row?.basis) }
  })
}

export function saleVatScope(
  ownership: unknown,
  basis: unknown,
): SaleSearchItem['vatScope'] {
  if (ownership === 'store') return 'vatModeStoreOwned'
  if (ownership === 'consignment' && basis === 'inclusive')
    return 'vatModeConsignmentPrivate'
  return undefined
}
