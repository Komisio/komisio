// Runs only inside owner-race's disposable migration database. Authentication
// and memberships are synthetic. Financial writes use the public commands.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as pause } from 'node:timers/promises'
import pg from 'pg'

async function one(client, sql, args) {
  const { rows } = await client.query(sql, args)
  assert.equal(rows.length, 1)
  return rows[0]
}

async function call(client, sql, args) {
  return (await one(client, 'select ' + sql + ' as value', args)).value
}

async function asUser(connectionString, actor, work) {
  const client = new pg.Client({ connectionString, statement_timeout: 15000 })
  await client.connect()
  try {
    await client.query('set role authenticated')
    await client.query("select set_config('request.jwt.claims',$1,false)", [
      JSON.stringify({ sub: actor, role: 'authenticated' }),
    ])
    return await work(client)
  } finally {
    await client.end()
  }
}

const email = (id) => [id, 'example.test'].join('@')

async function createStore(client, prices) {
  await client.query(
    await readFile(
      new URL('../supabase/tests/bag-reception-fixture.inc', import.meta.url),
      'utf8',
    ),
  )
  const tenant = await call(
    client,
    "create_tenant('Synthetic fixture',$1,$2)",
    ['fixture-' + randomUUID(), randomUUID()],
  )
  const seller = await call(
    client,
    "register_seller($1,$2,'Synthetic seller',$3,'')",
    [tenant, randomUUID(), email(randomUUID())],
  )
  const terms = await call(
    client,
    "publish_seller_agreement($1,$2,null,'Synthetic terms','Test only','en',false)",
    [tenant, randomUUID()],
  )
  await call(
    client,
    "record_agreement_evidence($1,$2,$3,$4,'Synthetic evidence')",
    [tenant, randomUUID(), seller, terms],
  )
  await call(
    client,
    "publish_store_policy($1,$2,null,(current_store_policy($1)->'policy') || $3::jsonb)",
    [
      tenant,
      randomUUID(),
      {
        vatModeConsignmentPrivate: 'consignment_margin',
        vatModeStoreOwned: 'store_full',
      },
    ],
  )
  await call(client, 'publish_accounting_map($1,$2,null,$3::jsonb)', [
    tenant,
    randomUUID(),
    {
      grossOre: { account: '1930', side: 'debit' },
      sellerCreditOre: { account: '2890', side: 'credit' },
      commissionOre: { account: '3010', side: 'credit' },
      commissionVatOre: { account: '2610', side: 'credit' },
    },
  ])
  const lines = []
  for (const priceOre of prices) {
    const bag = await call(
      client,
      "receive_bag_with_agreement($1,$2,$3,'',$4)",
      [tenant, randomUUID(), seller, terms],
    )
    const draft = randomUUID(),
      itemId = randomUUID()
    await call(
      client,
      "pg_temp.prepare_bag_reception($1,$2,$3,$4,0,'Synthetic coat','Jackets','Good')",
      [tenant, randomUUID(), bag, draft],
    )
    await call(client, "accept_item($1,$2,'reception_review',$3,1,$4)", [
      tenant,
      itemId,
      draft,
      priceOre,
    ])
    lines.push({ itemId, priceOre })
  }
  return { tenant, seller, lines, sale: randomUUID() }
}

const sell = (client, store, ref = 'shared-reference') =>
  call(
    client,
    "record_sale($1,$2,'manual',$3,'2026-10-20T12:00:00Z','SEK',$4::jsonb)",
    [store.tenant, store.sale, ref, JSON.stringify(store.lines)],
  )

const balance = (client, store) =>
  call(client, 'seller_balance($1,$2)', [store.tenant, store.seller])

async function freezeExport(client, store, total) {
  const close = await call(client, "generate_day_close($1,$2,'2026-10-20')", [
    store.tenant,
    randomUUID(),
  ])
  const exportOnce = () =>
    call(client, 'export_day_close($1,$2,$3)', [
      store.tenant,
      randomUUID(),
      close,
    ])
  const id = await exportOnce()
  assert.equal(await exportOnce(), id)
  assert.deepEqual(
    await one(
      client,
      'select debit_ore::int as debit,credit_ore::int as credit from accounting_exports where tenant_id=$1',
      [store.tenant],
    ),
    { debit: total, credit: total },
  )
  return id
}

// Compare whole rows including immutable IDs and timestamps, in stable order.
const evidence = (client, tenant) =>
  one(
    client,
    `
 select (select jsonb_agg(s order by s.id) from sales s where tenant_id=$1) sales,
 (select jsonb_agg(l order by l.id) from sale_lines l where tenant_id=$1) lines,
 (select jsonb_agg(e order by e.id) from accounting_exports e where tenant_id=$1) exports,
 (select jsonb_agg(c order by c.id) from seller_ledger_entries c
    where tenant_id=$1 and kind='credit_sale') credits`,
    [tenant],
  )

export async function prepareStoreUpgrade({ setup, connectionString }) {
  const owner = randomUUID(),
    other = randomUUID(),
    reader = randomUUID(),
    worker = randomUUID()
  for (const id of [owner, other, reader, worker]) {
    await setup.query(
      'insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())',
      [id, email(id)],
    )
  }
  const a = await asUser(connectionString, owner, (client) =>
    createStore(client, [50005, 12505]),
  )
  const b = await asUser(connectionString, other, async (client) => {
    const store = await createStore(client, [32505])
    assert.equal(await sell(client, store), store.sale)
    await freezeExport(client, store, 32505)
    assert.equal((await balance(client, store)).availableOre, 13002)
    return store
  })
  await setup.query(
    "insert into tenant_members(tenant_id,user_id,role) values($1,$2,'readonly')",
    [a.tenant, reader],
  )
  return {
    a,
    b,
    owner,
    other,
    reader,
    worker,
    before: await evidence(setup, b.tenant),
  }
}

// Wait for evidence of the competing transaction, not a guessed sleep.
async function raceAndReplay(setup, writer, competitor, store) {
  await writer.query('begin')
  try {
    // Discard the first result as if the response were lost after commit.
    await sell(writer, store)
    const lost = sell(
      competitor,
      { ...store, sale: randomUUID() },
      'second-checkout',
    ).then(
      () => null,
      (e) => e.message,
    )
    let blocked = false
    for (let n = 0; n < 200; n++) {
      blocked = await call(setup, '$1::int = any(pg_blocking_pids($2))', [
        writer.processID,
        competitor.processID,
      ])
      if (blocked) break
      await pause(10)
    }
    assert.ok(blocked, 'second sale must wait for the writer')
    await writer.query('commit')
    assert.equal(await lost, 'ITEM_ALREADY_SOLD')
  } catch (error) {
    await writer.query('rollback')
    throw error
  }
  assert.equal(await sell(competitor, store), store.sale)
  assert.equal(
    await sell(competitor, { ...store, sale: randomUUID() }),
    store.sale,
  )
}

async function settle(client, store) {
  const { tenant, seller } = store
  const line = await one(
    client,
    'select id from sale_lines where tenant_id=$1 and item_id=$2',
    [tenant, store.lines[1].itemId],
  )
  const id = randomUUID()
  const refund = () =>
    call(
      client,
      "record_return($1,$2,$3,12505,'Synthetic return','2026-10-21T12:00:00Z')",
      [tenant, id, line.id],
    )
  assert.equal(await refund(), id)
  assert.equal(await refund(), id)
  assert.equal((await balance(client, store)).availableOre, 20002)
  assert.deepEqual(
    await one(
      client,
      'select refund_ore::int as amount,sale_line_id from sale_returns where tenant_id=$1',
      [tenant],
    ),
    { amount: 12505, sale_line_id: line.id },
  )
  assert.equal(
    await call(
      client,
      "(select amount_ore::int from seller_ledger_entries where tenant_id=$1 and kind='credit_reversal' and reference_id=$2)",
      [tenant, id],
    ),
    -5002,
  )
  const payout = randomUUID(),
    approval = randomUUID(),
    payment = randomUUID()
  for (let n = 0; n < 2; n++) {
    assert.equal(
      await call(client, 'request_payout($1,$2,$3,20002)', [
        tenant,
        payout,
        seller,
      ]),
      payout,
    )
  }
  for (let n = 0; n < 2; n++) {
    assert.equal(
      await call(client, 'approve_payout($1,$2,$3)', [
        tenant,
        approval,
        payout,
      ]),
      approval,
    )
  }
  assert.equal((await balance(client, store)).reservedOre, 20002)
  for (let n = 0; n < 2; n++) {
    assert.equal(
      await call(client, "mark_payout_paid($1,$2,$3,'Synthetic payment')", [
        tenant,
        payment,
        payout,
      ]),
      payment,
    )
  }
  assert.deepEqual(
    await one(
      client,
      'select status,amount_ore::int as amount from payouts where tenant_id=$1',
      [tenant],
    ),
    { status: 'paid', amount: 20002 },
  )
  assert.deepEqual(await balance(client, store), {
    sellerId: seller,
    availableOre: 0,
    reservedOre: 0,
    creditedOre: 25004,
    paidOre: 20002,
    entries: 6,
  })
}

async function verifyWorker(connectionString, owner, worker, a, b) {
  await asUser(connectionString, worker, async (job) => {
    const attempt = randomUUID()
    const run = (tenant) =>
      call(job, 'run_automatic_day_closes($1,$2)', [tenant, attempt])
    await assert.rejects(run(a.tenant), /FORBIDDEN/)
    await call(owner, "enable_automation($1,$2,'day_close',$3)", [
      a.tenant,
      randomUUID(),
      email(worker),
    ])
    await call(job, 'accept_automation_grants()')
    await assert.rejects(run(b.tenant), /FORBIDDEN/)
    const result = await run(a.tenant)
    assert.deepEqual(await run(a.tenant), result)
    assert.equal(
      await call(
        owner,
        "(select count(*)::int from access_events where tenant_id=$1 and action='day_close.automatic_run' and target_id=$2)",
        [a.tenant, attempt],
      ),
      1,
    )
    await assert.rejects(balance(job, a), /FORBIDDEN/)
    await call(owner, "disable_automation($1,'day_close')", [a.tenant])
    await assert.rejects(run(a.tenant), /FORBIDDEN/)
  })
}

export async function verifyStoreUpgrade({ setup, connectionString }, fixture) {
  const { a, b, owner, other, reader, worker, before } = fixture
  assert.deepEqual(await evidence(setup, b.tenant), before)
  await asUser(connectionString, owner, async (writer) => {
    await assert.rejects(balance(writer, b), /FORBIDDEN/)
    await assert.rejects(sell(writer, b), /FORBIDDEN/)
    assert.equal(
      await call(
        writer,
        '(select count(*)::int from accounting_exports where tenant_id=$1)',
        [b.tenant],
      ),
      0,
    )
    // Close a real connection before COMMIT. The surviving session must
    // be able to retry the same request without inheriting a partial sale.
    await asUser(connectionString, owner, async (interrupted) => {
      await interrupted.query('begin')
      assert.equal(await sell(interrupted, a), a.sale)
    })
    assert.equal((await balance(writer, a)).availableOre, 0)
    await asUser(connectionString, owner, (competitor) =>
      raceAndReplay(setup, writer, competitor, a),
    )
    await freezeExport(writer, a, 62510)
    const original = await evidence(setup, a.tenant)
    assert.equal(original.sales.length, 1)
    assert.equal(original.sales[0].total_ore, 62510)
    assert.equal(original.credits.length, 2)
    assert.deepEqual(
      [...original.lines]
        .sort((x, y) => x.line_no - y.line_no)
        .map((line) => [
          line.price_ore,
          line.commission_ore,
          line.seller_credit_ore,
        ]),
      [
        [50005, 30003, 20002],
        [12505, 7503, 5002],
      ],
    )
    await asUser(connectionString, reader, async (read) => {
      assert.equal((await balance(read, a)).availableOre, 25004)
      await assert.rejects(balance(read, b), /FORBIDDEN/)
      await assert.rejects(
        call(read, 'request_payout($1,$2,$3,20002)', [
          a.tenant,
          randomUUID(),
          a.seller,
        ]),
        /FORBIDDEN/,
      )
      assert.equal(
        await call(
          read,
          '(select count(*)::int from sales where tenant_id=$1)',
          [b.tenant],
        ),
        0,
      )
    })
    await settle(writer, a)
    await verifyWorker(connectionString, writer, worker, a, b)
    assert.deepEqual(await evidence(setup, a.tenant), original)
  })
  await asUser(connectionString, other, async (client) => {
    assert.equal(await sell(client, b), b.sale)
    await assert.rejects(balance(client, a), /FORBIDDEN/)
    assert.equal((await balance(client, b)).availableOre, 13002)
  })
  assert.deepEqual(await evidence(setup, b.tenant), before)
  console.log(
    'PASS: two-store upgrade, concurrent checkout, lost response, refund, payout, export and worker isolation.',
  )
}
