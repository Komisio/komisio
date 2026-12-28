import pg from 'pg'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sweep } from './index-similar-items.mjs'
import { localTestUrl } from '../tests/helpers/local-services.ts'
const client = new pg.Client({
  connectionString: localTestUrl(
    'TEST_DATABASE_URL',
    'postgresql://postgres@127.0.0.1:54322/postgres',
  ),
})
await client.connect()
try {
  const fixture = (name) =>
    readFileSync(
      new URL('../supabase/tests/' + name + '.inc', import.meta.url),
      'utf8',
    )
  await client.query('begin')
  await client.query(fixture('bag-reception-fixture'))
  await client.query(fixture('similar-items-fixture'))
  await client.query(`insert into fx select gen_random_uuid(),gen_random_uuid(),'Test bag '||n,'Bags',20000 from generate_series(1,23) n;
 select pg_temp.prepare_bag_reception(current_setting('test.tenant')::uuid,gen_random_uuid(),current_setting('test.bag')::uuid,draft,0,title,category,'Good') from fx where category='Bags';
 select accept_item(current_setting('test.tenant')::uuid,id,'reception_review',draft,1,price) from fx where category='Bags';`)
  await client.query('reset role')
  const tenant = (await client.query("select current_setting('test.tenant') t"))
    .rows[0].t
  await client.query(
    'create role similar_synthetic_worker nologin;grant usage on schema komisio_private to similar_synthetic_worker; grant execute on function komisio_private.similar_page(uuid,uuid,boolean),komisio_private.similar_finish(uuid,uuid,text,text) to similar_synthetic_worker',
  )
  await client.query(
    'insert into komisio_private.similar_stores(tenant_id,worker,daily_inputs) values($1,session_user,27)',
    [tenant],
  )
  await client.query(
    'grant similar_synthetic_worker to current_user; set local role similar_synthetic_worker',
  )
  const batches = []
  const transport = async (url, o) => {
    const { input, model, dimensions } = JSON.parse(o.body)
    assert.ok(!o.body.includes(tenant))
    assert.ok(!o.body.includes('example.test'))
    assert.ok(!o.body.includes('Seller'))
    batches.push(input.length)
    return Response.json({
      model,
      usage: { prompt_tokens: input.length * 10 },
      data: input
        .map((text, index) => ({
          index,
          embedding: Array.from({ length: dimensions }, (_, i) =>
            Number(i === 0),
          ),
        }))
        .reverse(),
    })
  }
  const opts = { tenant, embed: true, key: 'synthetic', transport }
  const first = await sweep(client, opts)
  console.log('first', first)
  assert.equal(first.indexed, 27)
  assert.deepEqual(batches, [24, 3])
  const second = await sweep(client, opts)
  assert.equal(second.indexed, 0)
  assert.equal(second.waiting, 0)
  assert.deepEqual(batches, [24, 3])
  console.log('replay', second)
} finally {
  await client.query('rollback')
  await client.end()
}
