// Run with node --import tsx scripts/test-shopify-pos.mjs against a local
// test database. All provider responses are synthetic. No external transport.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import sharp from 'sharp'
import { itemBarcode } from '../lib/labels/browser-barcode.ts'
import { decodeRenderedCode128 } from '../tests/helpers/rendered-barcode.ts'
import {
  productPayload,
  productSetInput,
} from '../extensions/shopify/products.ts'
import {
  listPaidOrders,
  orderToEvidence,
} from '../extensions/shopify/orders.ts'
import { localTestUrl } from '../tests/helpers/local-services.ts'

assert(
  process.env.TEST_DATABASE_URL,
  'Set TEST_DATABASE_URL to an isolated local test database',
)
const url = new URL(localTestUrl('TEST_DATABASE_URL', ''))
assert(url.protocol === 'postgresql:' || url.protocol === 'postgres:')
assert(
  !url.search && !url.hash && url.hostname === '127.0.0.1',
  'Use a direct IPv4 loopback database URL',
)
const db = new pg.Client({
  host: '127.0.0.1',
  port: Number(url.port || 5432),
  database: decodeURIComponent(url.pathname.slice(1)),
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  ssl: false,
})
// Fail closed even if a future adapter accidentally ignores the test transport.
globalThis.fetch = async () => {
  throw new Error('External requests are disabled in this rehearsal')
}
const location = 'gid://shopify/Location/1'
const fixture = 'fixture.myshopify.com'
const payment = (amount) => ({ shopMoney: { amount, currencyCode: 'SEK' } })
const orderId = 'gid://shopify/Order/930'
const owner = randomUUID(),
  otherOwner = randomUUID()
const seller = randomUUID(),
  consigned = randomUUID(),
  owned = randomUUID()
const query = async (sql, ...args) => (await db.query(sql, args)).rows
async function one(sql, ...args) {
  const rows = await query(sql, ...args)
  assert.equal(rows.length, 1)
  return rows[0]
}
async function asOwner(actor) {
  await db.query('set local role authenticated')
  await query(
    "select set_config('request.jwt.claims',$1,true)",
    JSON.stringify({ sub: actor, role: 'authenticated' }),
  )
}
async function store(actor) {
  await asOwner(actor)
  const { id } = await one(
    "select create_tenant('Synthetic',$1,gen_random_uuid()) id",
    'pos-' + randomUUID(),
  )
  await query(
    "select publish_store_policy($1,gen_random_uuid(),null,(current_store_policy($1)->'policy')||$2::jsonb)",
    id,
    {
      vatModeConsignmentPrivate: 'consignment_margin',
      vatModeStoreOwned: 'store_full',
    },
  )
  await query(
    "select store_shopify_connection($1,$2,'Synthetic','SEK',$3::jsonb,'read_orders',null)",
    id,
    fixture,
    { iv: 'unused', data: 'unused', tag: 'unused' },
  )
  await query(
    'select save_shopify_sync_settings($1,$2,0,$3::jsonb)',
    id,
    fixture,
    {
      mode: 'pos',
      locationId: location,
      locationName: 'Fixture',
      webPublicationId: null,
      posPublicationId: 'gid://shopify/Publication/2',
    },
  )
  return id
}

async function prepare(tenant) {
  await query(
    "select register_seller($1,$2,'Synthetic','','unused')",
    tenant,
    seller,
  )
  const { agreement } = await one(
    "select publish_seller_agreement($1,gen_random_uuid(),null,'Synthetic','Fixture','en',false) agreement",
    tenant,
  )
  await query(
    "select record_agreement_evidence($1,gen_random_uuid(),$2,$3,'Fixture')",
    tenant,
    seller,
    agreement,
  )
  const { bag } = await one(
    "select receive_bag_with_agreement($1,gen_random_uuid(),$2,'',$3) bag",
    tenant,
    seller,
    agreement,
  )
  const draft = randomUUID()
  await query(
    "select pg_temp.prepare_bag_reception($1,gen_random_uuid(),$2,$3,0,'Synthetic coat','Coats','Good') draft",
    tenant,
    bag,
    draft,
  )
  await query(
    "select accept_item($1,$2,'reception_review',$3,1,20000)",
    tenant,
    consigned,
    draft,
  )
  await query(
    "select accept_item($1,$2,'purchase',register_purchase($1,gen_random_uuid(),'Synthetic',1500,'Fixture',true),null,5000)",
    tenant,
    owned,
  )
}
async function variant(tenant, item, index) {
  const { id } = await one(
    'select prepare_shopify_product($1,$2) id',
    tenant,
    item,
  )
  const { payload } = await one(
    'select payload from shopify_product_exports where tenant_id=$1 and id=$2',
    tenant,
    id,
  )
  const [v] = productSetInput(productPayload.parse(payload), location, null)
    .input.variants
  assert.equal(v.sku, 'K-' + item)
  assert(v.barcode && v.barcode === payload.reference)
  const pixels = await sharp(Buffer.from(itemBarcode(payload.reference)))
    .png()
    .toBuffer()
  const decoded = await decodeRenderedCode128(pixels)
  assert.equal(decoded.text, v.barcode)
  assert.equal(v.inventoryQuantities[0].locationId, location)
  const gid = 'gid://shopify/ProductVariant/' + index
  await query(
    "select finish_shopify_product($1,$2,'synced',null,$3,$4,$5)",
    tenant,
    id,
    'gid://shopify/Product/' + index,
    gid,
    'gid://shopify/InventoryItem/' + index,
  )
  return {
    sku: v.sku,
    variant: { id: gid },
    barcode: v.barcode,
    price: v.price,
  }
}

async function observe(a, b) {
  assert.notEqual(a.barcode, b.barcode)
  assert.deepEqual([a.price, b.price], ['200.00', '50.00'])
  const items = [
    {
      sku: a.sku,
      variant: a.variant,
      title: 'Coat',
      quantity: 1,
      discountedTotalSet: payment('180.00'),
    },
    {
      sku: b.sku,
      variant: b.variant,
      title: 'Scarf',
      quantity: 1,
      discountedTotalSet: payment('50.00'),
    },
  ]
  const stamp = (offset) => new Date(Date.now() - offset).toISOString()
  const createdAt = stamp(120000),
    returned = stamp(60000)
  const pageInfo = { hasNextPage: false }
  const sale = {
    id: orderId,
    name: '#930',
    createdAt,
    updatedAt: createdAt,
    displayFinancialStatus: 'PAID',
    sourceName: 'pos',
    retailLocation: { id: location },
    test: true,
    cancelledAt: null,
    refunds: [],
    lineItems: { nodes: items, pageInfo },
  }
  // Return both lines in reverse order. Refund line numbers are local to
  // the refund, never a reference to the original order position.
  const refund = {
    id: 'gid://shopify/Refund/931',
    createdAt: returned,
    totalRefundedSet: payment('230.00'),
    refundLineItems: {
      pageInfo,
      nodes: [
        {
          lineItem: items[1],
          quantity: 1,
          subtotalSet: payment('40.00'),
          totalTaxSet: payment('10.00'),
        },
        {
          lineItem: items[0],
          quantity: 1,
          subtotalSet: payment('180.00'),
          totalTaxSet: payment('0.00'),
        },
      ],
    },
  }
  const read = async (node) => {
    const http = async (_url, init) => {
      const { query } = JSON.parse(init.body)
      assert.match(query, /^query PaidOrders/)
      assert.doesNotMatch(query, /mutation/)
      return Response.json({
        data: {
          orders: { nodes: [node], pageInfo: { ...pageInfo, endCursor: null } },
        },
      })
    }
    const [record] = await listPaidOrders(fixture, 'unused', createdAt, http)
    return orderToEvidence(record)
  }
  const paid = await read(sale)
  const refunded = await read({
    ...sale,
    displayFinancialStatus: 'REFUNDED',
    updatedAt: returned,
    refunds: [refund],
  })
  assert.equal(paid.amountOre, 23000)
  assert.deepEqual(
    paid.lines.map((l) => l.priceOre),
    [18000, 5000],
  )
  assert.equal(refunded.refunds[0].amountOre, paid.amountOre)
  assert.deepEqual(
    refunded.refunds[0].lines.map((l) => l.amountOre),
    [5000, 18000],
  )
  return { paid, refunded }
}

async function replay(tenant, record, acceptTest = true) {
  assert.equal(record.test, true)
  const { cursor } = await one('select shopify_order_cursor($1) cursor', tenant)
  await query(
    'select record_shopify_order_page($1,gen_random_uuid(),$2,$2,$3::jsonb,$4)',
    tenant,
    cursor,
    JSON.stringify([record]),
    acceptTest,
  )
}
async function preview(tenant) {
  const { balance } = await one(
    'select seller_balance($1,$2) balance',
    tenant,
    seller,
  )
  return Number(balance.availableOre)
}

async function rehearse() {
  await db.query(
    readFileSync(
      new URL('../supabase/tests/bag-reception-fixture.inc', import.meta.url),
      'utf8',
    ),
  )
  await query(
    'insert into auth.users(id,email_confirmed_at) values ($1,now()),($2,now())',
    owner,
    otherOwner,
  )
  const tenant = await store(owner)
  await prepare(tenant)
  const a = await variant(tenant, consigned, 1)
  const b = await variant(tenant, owned, 2)
  const { paid, refunded } = await observe(a, b)
  assert.equal(await preview(tenant), 0)
  const unknown = structuredClone(paid)
  unknown.lines[1].sku = null
  delete unknown.lines[1].variantGid
  for (const [sample, accept, expected] of [
    [paid, false, 'test'],
    [unknown, true, 'unknown_sku'],
    [
      { ...paid, retailLocationGid: 'gid://shopify/Location/2' },
      true,
      'location',
    ],
  ]) {
    await db.query('savepoint held')
    await replay(tenant, sample, accept)
    const result = await one(
      'select hold_reason from shopify_orders where tenant_id=$1',
      tenant,
    )
    assert.equal(result.hold_reason, expected)
    assert.equal(
      (await query('select id from sales where tenant_id=$1', tenant)).length,
      0,
    )
    assert.equal(await preview(tenant), 0)
    await db.query('rollback to held')
  }
  await replay(tenant, paid)
  const stored = await one(
    'select id,name,is_test,source_name,retail_location_gid,hold_reason from shopify_orders where tenant_id=$1 and order_gid=$2',
    tenant,
    orderId,
  )
  assert.deepEqual(
    [
      stored.name,
      stored.is_test,
      stored.source_name,
      stored.retail_location_gid,
      stored.hold_reason,
    ],
    ['#930', true, 'pos', location, null],
  )
  const sale = await one(
    "select id,total_ore from sales where tenant_id=$1 and provider='shopify' and external_id=$2",
    tenant,
    orderId,
  )
  assert.equal(Number(sale.total_ore), 23000)
  const lines = await query(
    'select id,item_id,price_ore,seller_credit_ore from sale_lines where tenant_id=$1 and sale_id=$2 order by line_no',
    tenant,
    sale.id,
  )
  assert.deepEqual(
    lines.map((l) => [l.item_id, Number(l.price_ore)]),
    [
      [consigned, 18000],
      [owned, 5000],
    ],
  )
  const credit = Number(lines[0].seller_credit_ore)
  assert(credit > 0)
  assert.equal(Number(lines[1].seller_credit_ore), 0)
  assert.equal(await preview(tenant), credit)
  await replay(tenant, refunded)
  await replay(tenant, refunded)
  const returns = await query(
    `select r.sale_line_id,r.item_id,r.refund_ore
   from shopify_refunds f join shopify_refund_outcomes o on o.tenant_id=f.tenant_id and o.refund_id=f.id
   join sale_returns r on r.tenant_id=o.tenant_id and r.id=o.return_id
   where f.tenant_id=$1 and f.order_id=$2 order by o.line_no`,
    tenant,
    stored.id,
  )
  assert.deepEqual(
    returns.map((r) => [r.sale_line_id, r.item_id, Number(r.refund_ore)]),
    [
      [lines[1].id, owned, 5000],
      [lines[0].id, consigned, 18000],
    ],
  )
  const entries = await query(
    'select reference_id,kind,amount_ore from seller_ledger_entries where tenant_id=$1 and seller_id=$2 order by amount_ore desc',
    tenant,
    seller,
  )
  assert.deepEqual(
    entries.map((e) => [e.kind, Number(e.amount_ore)]),
    [
      ['credit_sale', credit],
      ['credit_reversal', -credit],
    ],
  )
  assert.equal(entries[0].reference_id, lines[0].id)
  const reversal = await one(
    'select sale_line_id from sale_returns where tenant_id=$1 and id=$2',
    tenant,
    entries[1].reference_id,
  )
  assert.equal(reversal.sale_line_id, lines[0].id)
  assert.equal(await preview(tenant), 0)
  assert.equal(
    (await query('select id from payouts where tenant_id=$1', tenant)).length,
    0,
  )
  console.log(
    'PASS synthetic mixed cart 200 - 20 + 50 = 230 SEK. Two distinct Code 128 images decoded in software. Both return lines mapped exactly once.',
  )
  console.log(
    'PASS settlement preview in minor units',
    [0, credit, 0],
    'No payout.',
  )
  const other = await store(otherOwner)
  assert.equal(
    (await query('select id from shopify_orders where tenant_id=$1', tenant))
      .length,
    0,
  )
  assert.equal(
    (
      await query(
        'select id from seller_ledger_entries where tenant_id=$1',
        tenant,
      )
    ).length,
    0,
  )
  await replay(other, paid)
  assert(
    (
      await one(
        'select hold_reason from shopify_orders where tenant_id=$1',
        other,
      )
    ).hold_reason,
  )
  assert.equal(
    (await query('select id from sales where tenant_id=$1', other)).length,
    0,
  )
  console.log(
    'PASS test-order, unknown SKU and wrong-location holds and second-store isolation. No real scan, payment, notification or external calls.',
  )
}
await db.connect()
try {
  await db.query('begin')
  await rehearse()
} finally {
  try {
    await db.query('rollback')
    const left = await query(
      'select id from auth.users where id in ($1,$2)',
      owner,
      otherOwner,
    )
    assert.equal(left.length, 0)
    console.log('PASS transaction rolled back and test identities removed.')
  } finally {
    await db.end()
  }
}
