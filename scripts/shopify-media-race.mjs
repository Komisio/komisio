import pg from 'pg'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'

export async function raceShopifyMedia({ setup, connectionString }) {
  const owner = randomUUID(),
    item = randomUUID(),
    photo = randomUUID()
  await setup.query(
    'insert into auth.users(id,email_confirmed_at) values($1,now())',
    [owner],
  )
  const clients = [0, 1].map(() => new pg.Client({ connectionString }))
  try {
    for (const c of clients) {
      await c.connect()
      await c.query('set role authenticated')
      await c.query("select set_config('request.jwt.claims',$1,false)", [
        JSON.stringify({ sub: owner, role: 'authenticated' }),
      ])
    }
    const [a] = clients
    const tenant = (
      await a.query("select create_tenant('Synthetic',$1,$2) id", [
        'media-' + owner,
        randomUUID(),
      ])
    ).rows[0].id
    await setup.query(
      'insert into komisio_private.shopify_media_pilots(tenant_id) values($1)',
      [tenant],
    )
    await a.query(
      "select publish_store_policy($1,$2,null,(current_store_policy($1)->'policy')||$3::jsonb)",
      [
        tenant,
        randomUUID(),
        {
          vatModeConsignmentPrivate: 'consignment_margin',
          vatModeStoreOwned: 'store_full',
        },
      ],
    )
    await a.query(
      "select accept_item($1,$2,'purchase',register_purchase($1,$3,'Synthetic',10000,'Fixture',true),null,20000)",
      [tenant, item, randomUUID()],
    )
    await a.query(
      "select store_shopify_connection($1,'fixture.myshopify.com','Synthetic','SEK',$2,'read_products',null)",
      [tenant, { iv: 'a', tag: 'b', data: 'c' }],
    )
    await setup.query(
      "insert into storage.objects(bucket_id,name) values('item-photos',$1)",
      [[tenant, item, photo + '.jpg'].join('/')],
    )
    await a.query("select change_item_photo($1,$2,$3,0,'add',$4)", [
      tenant,
      randomUUID(),
      item,
      photo,
    ])
    const state = async () =>
      (await a.query('select shopify_media_state($1,$2) as s', [tenant, item]))
        .rows[0].s
    const expected = (await state()).context
    const images = [
      {
        photoId: photo,
        derivative: { format: 'jpeg-v1', bytes: 512, sha256: 'b'.repeat(64) },
      },
    ]
    await setup.query('begin')
    await setup.query('select id from tenants where id=$1 for update', [tenant])
    const attempts = clients.map((c) =>
      c
        .query('select approve_shopify_media($1,$2,$3,$4,$5)', [
          tenant,
          item,
          randomUUID(),
          expected,
          JSON.stringify(images),
        ])
        .then(
          () => 'saved',
          (err) => err.message,
        ),
    )
    let waiting = 0
    try {
      for (let i = 0; i < 100; i++) {
        waiting = (
          await setup.query(
            "select count(*)::int as n from pg_stat_activity where pid=any($1::int[]) and wait_event_type='Lock'",
            [clients.map((c) => c.processID)],
          )
        ).rows[0].n
        if (waiting === 2) break
        await pause(20)
      }
    } finally {
      await setup.query('rollback')
    }
    const results = await Promise.all(attempts)
    assert.equal(waiting, 2)
    assert.deepEqual(results.sort(), ['SHOPIFY_MEDIA_CHANGED', 'saved'])
    assert.equal((await state()).approved.version, 1)
    console.log('Concurrent Shopify approvals committed exactly one version.')
  } finally {
    await Promise.all(clients.map((c) => c.end()))
  }
}
