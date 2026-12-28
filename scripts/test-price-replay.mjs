import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  database,
  readSnapshot,
  replay,
  replayOptions,
  rankCohort,
} from './replay-pricing.mjs'
import { demoCohort } from './replay-fixture.mjs'
import { replayCohort } from '../lib/assistance/price-replay.ts'
import { embeddingModel } from '../lib/assistance/item-embeddings.ts'

const client = database()
await client.connect()
try {
  const sample = demoCohort()
  const c = replayCohort.parse(sample)
  const target = c.items.find((i) => i.acceptedAt === c.from)
  const ranks = await rankCohort(client, c)
  const sales = ranks.get(target.id).text
  assert.deepEqual(
    sales.map((s) => s.soldOre),
    [21000, 18000, 16000, 14000],
  )
  assert.ok(!sales.some((s) => s.id === target.id))
  const changed = structuredClone(c)
  const altered = changed.items.find((i) => i.id === target.id)
  altered.acceptedOre = 33000
  altered.sales[0].ore = 31000
  const alternate = await rankCohort(client, changed)
  assert.deepEqual(alternate.get(target.id), ranks.get(target.id))
  const offline = await replay(
    client,
    sample,
    replayOptions(['--demo'], {}),
    () => assert.fail('offline network request'),
  )
  assert.deepEqual(offline.preflight, {
    uniqueDescriptions: 3,
    targetsWithText: 6,
  })
  assert.equal(offline.scorable, 5)
  assert.equal(offline.text.scored, 3)
  assert.equal(offline.text.predictions, 5)
  assert.equal(offline.paired.textVsAccepted.count, 3)
  assert.equal(offline.hybrid, null)
  assert.equal(offline.selected, null)
  assert.equal(offline.text.medianAbsoluteErrorOre, 2000)
  assert.equal(offline.text.meanAbsoluteErrorOre, 3700)
  assert.ok(!JSON.stringify(offline).includes(target.title))
  assert.ok(!JSON.stringify(offline).includes(target.id))
  console.log('Offline text retrieval, actual outcomes and privacy OK')

  // Exercise both production clients without transmitting any data.
  const env = { KOMISIO_REPLAY_KEY: 'fixture' }
  const options = (n, g) =>
    replayOptions(['fixture.json', '--openai', String(n), String(g)], env)
  assert.throws(() => replayOptions(['fixture.json', '--openai', '5', '6'], {}))
  assert.throws(() => replayOptions(['--demo', '--openai', '5', '6'], env))
  assert.throws(() =>
    replayOptions(['fixture.json', '--openai', '5', '501'], env),
  )
  let requests = 0
  const transport = async (url, init) => {
    requests++
    const payload = JSON.parse(init.body)
    assert.ok(!init.body.includes(target.id) && !init.body.includes(c.storeId))
    if (url.endsWith('/embeddings')) {
      assert.equal(payload.model, embeddingModel)
      // Synthetic vectors deliberately exercise the semantic-only branch.
      const data = payload.input.map((title, index) => ({
        index,
        embedding: Array.from({ length: 512 }, (_, j) =>
          Number(j === (title.includes('coat') ? 1 : 0)),
        ),
      }))
      return Response.json({
        data,
        model: embeddingModel,
        usage: { prompt_tokens: 42 },
      })
    }
    assert.equal(url, 'https://api.openai.com/v1/responses')
    const body = JSON.parse(payload.input)
    assert.ok(
      body.examples.every(
        (e) => Object.keys(e).sort().join(',') === 'index,title',
      ),
    )
    assert.deepEqual(Object.keys(body).sort(), ['examples', 'target'])
    const indexes = body.target.includes('lamp') ? [] : [0, 1, 2]
    return Response.json({
      status: 'completed',
      output: [
        {
          type: 'message',
          content: [{ type: 'output_text', text: JSON.stringify({ indexes }) }],
        },
      ],
      usage: { input_tokens: 100, output_tokens: 8 },
    })
  }
  await assert.rejects(
    replay(client, sample, options(2, 10), transport),
    /LIMITS/,
  )
  await assert.rejects(
    replay(client, sample, options(10, 1), transport),
    /LIMITS/,
  )
  assert.equal(requests, 0)
  const compared = await replay(client, sample, options(10, 10), transport)
  assert.equal(compared.usage.embeddingInputs, 3)
  assert.equal(compared.usage.embeddingTokens, 42)
  assert.equal(compared.usage.selectorCalls, 6)
  assert.equal(compared.usage.selectorInputTokens, 600)
  assert.equal(compared.usage.selectorUsageMissing, 0)
  assert.equal(compared.hybrid.scored, 4)
  assert.equal(compared.selected.abstained, 1)
  assert.equal(compared.selected.failures, 0)
  assert.equal(compared.paired.selectedVsHybrid.count, 3)
  assert.equal(compared.selected.scored, 3)
  assert.equal(requests, 7)
  console.log(
    'Synthetic vectors, selector abstention, budgets and paired comparisons OK',
  )

  await client.query('begin')
  try {
    for (const name of ['bag-reception-fixture', 'similar-items-fixture'])
      await client.query(
        await readFile(
          new URL('../supabase/tests/' + name + '.inc', import.meta.url),
          'utf8',
        ),
      )
    const tenant = (
      await client.query("select current_setting('test.tenant') t")
    ).rows[0].t
    await client.query(
      "select correct_item_attribute($1,gen_random_uuid(),(select id from fx where title='Red jacket'),'description','Later edit','Correction')",
      [tenant],
    )
    await client.query(
      "select record_sale($1,gen_random_uuid(),'manual','replay-1',now(),'SEK',jsonb_build_array(jsonb_build_object('itemId',(select id from fx where title='Red jacket'),'priceOre',24000)))",
      [tenant],
    )
    await client.query('reset role')
    await client.query('select pg_sleep(0.01)')
    const params = [
      tenant,
      '2020-01-01T00:00:00Z',
      (
        await client.query('select clock_timestamp() cutoff')
      ).rows[0].cutoff.toISOString(),
    ]
    assert.deepEqual(
      replayOptions(['--snapshot', ...params], {}).snapshot,
      params,
    )
    const snapshot = await readSnapshot(client, params)
    const parsed = replayCohort.parse(snapshot)
    assert.equal(parsed.items.length, 4)
    const red = parsed.items.find((x) => x.title.includes('Red jacket'))
    assert.equal(red.acceptedOre, 30000)
    assert.equal(red.sales[0].ore, 24000)
    assert.ok(!JSON.stringify(snapshot).includes('Later edit'))
    assert.ok(!JSON.stringify(snapshot).includes('Seller'))
    console.log(
      'Local snapshot uses the frozen revision and original and final prices OK',
    )
  } finally {
    await client.query('rollback')
  }
} finally {
  await client.end()
}
