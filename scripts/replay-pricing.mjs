import pg from 'pg'
import { z } from 'zod'
import { readFile, stat } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'
import {
  replayCohort,
  priorSales,
  evaluateReplay,
} from '../lib/assistance/price-replay.ts'
import { boundedJson } from '../lib/http/bounded-json.ts'
import { priceGuide } from '../lib/assistance/price-guide.ts'
import { embedItems } from '../lib/assistance/item-embeddings.ts'
import { localTestUrl } from '../tests/helpers/local-services.ts'
import { demoCohort } from './replay-fixture.mjs'

// Only imported rows in a local temporary table. Keep the two scoring
// expressions in sync with public.similar_reception_sales.
const rankingSql = `
with scores as materialized (
 select d.id,d.title,h.ore,h.sold_at,
 case when strpos(lower(d.title),lower(q.title))>0 then 1.0
  else extensions.similarity(lower(d.title),lower(q.title)) end lexical,
 1-(d.embedding operator(extensions.<=>) q.embedding) semantic
 from jsonb_to_recordset($1::jsonb) h(id uuid,ore bigint,sold_at bigint)
 join pg_temp.replay_documents d on d.id=h.id
 cross join pg_temp.replay_documents q where q.id=$2 and d.id<>q.id
), ranked as (
 (select 'text' mode,*,lexical*0.85 score from scores where lexical>=0.18
  order by score desc,sold_at desc,id limit 6)
 union all
 (select 'hybrid' mode,*,greatest(lexical*0.85,coalesce(semantic,0)*0.75+lexical*0.25) score
  from scores where $3::boolean and (lexical>=0.18 or semantic>=0.45)
  order by score desc,sold_at desc,id limit 6)
)
select mode,id,title,ore from ranked order by mode,score desc,sold_at desc,id`

export function database() {
  const url = new URL(
    localTestUrl(
      'TEST_DATABASE_URL',
      'postgresql://postgres@127.0.0.1:54322/postgres',
    ),
  )
  if (!['postgresql:', 'postgres:'].includes(url.protocol) || url.search)
    throw Error('LOCAL_DB')
  return new pg.Client({
    connectionString: url.href,
    connectionTimeoutMillis: 5000,
    statement_timeout: 20000,
  })
}

export async function rankCohort(client, c, vectors) {
  const rankings = new Map()
  await client.query('begin')
  try {
    await client.query(
      'create temporary table replay_documents(id uuid primary key,title text not null, embedding extensions.vector(512)) on commit drop',
    )
    const rows = c.items.filter((i) => i.title)
    for (let offset = 0; offset < rows.length; offset += 100) {
      const page = rows.slice(offset, offset + 100).map((i) => {
        const v = vectors?.get(i.title)
        if (vectors && !v) throw Error('MISSING_VECTOR')
        return { id: i.id, title: i.title, vec: v ? JSON.stringify(v) : null }
      })
      await client.query(
        'insert into pg_temp.replay_documents select id,title,vec::extensions.vector(512) from jsonb_to_recordset($1::jsonb) d(id uuid,title text,vec text)',
        [JSON.stringify(page)],
      )
    }
    for (const target of rows) {
      if (target.acceptedAt < c.from) continue
      const sales = priorSales(c.items, target).map((s) => ({
        id: s.id,
        ore: s.ore,
        sold_at: s.soldAt,
      }))
      const result = { text: [], ...(vectors ? { hybrid: [] } : {}) }
      if (sales.length) {
        const hits = await client.query(rankingSql, [
          JSON.stringify(sales),
          target.id,
          !!vectors,
        ])
        for (const r of hits.rows)
          result[r.mode].push({
            id: r.id,
            title: r.title,
            state: 'sold',
            soldOre: Number(r.ore),
            acceptedOre: null,
            days: 0,
          })
      }
      rankings.set(target.id, result)
    }
    return rankings
  } finally {
    await client.query('rollback')
  }
}

export function replayOptions(args, env) {
  const input = args[0]
  if (!input) throw Error('USAGE')
  const snapshot =
    input === '--snapshot'
      ? z
          .tuple([
            z.uuid(),
            z.iso.datetime({ offset: true }),
            z.iso.datetime({ offset: true }),
          ])
          .parse(args.slice(1, 4))
      : null
  if (snapshot && Date.parse(snapshot[1]) >= Date.parse(snapshot[2]))
    throw Error('DATES')
  const options = args.slice(snapshot ? 4 : 1)
  if (!options.length) return { input, snapshot }
  if (options.length !== 3) throw Error('USAGE')
  const [mode, limit, guides] = options
  if (
    input === '--demo' ||
    mode !== '--openai' ||
    !/^\d+$/.test(limit) ||
    !/^\d+$/.test(guides)
  )
    throw Error('USAGE')
  const maxInputs = Number(limit),
    maxGuides = Number(guides)
  const key = env.KOMISIO_REPLAY_KEY?.trim()
  if (!key || maxInputs < 1 || maxInputs > 5000 || maxGuides > 500)
    throw Error('LIMITS')
  return { input, snapshot, key, maxInputs, maxGuides }
}

export async function replay(client, raw, opt, transport = fetch) {
  const c = replayCohort.parse(raw)
  const texts = [...new Set(c.items.map((i) => i.title).filter(Boolean))]
  const targets = c.items.filter((i) => i.acceptedAt >= c.from && i.title)
  const usage = {
    embeddingInputs: 0,
    embeddingTokens: 0,
    selectorCalls: 0,
    selectorInputTokens: 0,
    selectorOutputTokens: 0,
    selectorUsageMissing: 0,
  }
  const start = performance.now()
  let vectors
  if (opt.key) {
    // Refuse the entire job rather than selecting a favorable subset.
    if (
      texts.length > opt.maxInputs ||
      (opt.maxGuides && targets.length > opt.maxGuides)
    )
      throw Error('LIMITS')
    vectors = new Map()
    for (let i = 0; i < texts.length; i += 24) {
      const batch = texts.slice(i, i + 24)
      const result = await embedItems(
        batch,
        opt.key,
        AbortSignal.timeout(20000),
        transport,
      )
      usage.embeddingInputs += batch.length
      usage.embeddingTokens += result.tokens
      batch.forEach((text, j) => vectors.set(text, result.vectors[j]))
    }
  }
  const rankings = await rankCohort(client, c, vectors)
  const select =
    opt.key && opt.maxGuides
      ? async (title, examples) => {
          if (usage.selectorCalls >= opt.maxGuides) throw Error('LIMITS')
          usage.selectorCalls++
          usage.selectorUsageMissing++
          return priceGuide(
            title,
            examples,
            opt.key,
            AbortSignal.timeout(7000),
            async (url, init) => {
              const response = await transport(url, init)
              if (response.ok) {
                const payload = await boundedJson(response, 32768)
                const u = payload?.usage
                if (
                  Number.isSafeInteger(u?.input_tokens) &&
                  Number.isSafeInteger(u?.output_tokens)
                ) {
                  usage.selectorInputTokens += u.input_tokens
                  usage.selectorOutputTokens += u.output_tokens
                  usage.selectorUsageMissing--
                }
                return Response.json(payload)
              }
              return response
            },
          )
        }
      : undefined
  const report = await evaluateReplay(c, rankings, !!vectors, select)
  return {
    source:
      opt.input === '--demo'
        ? 'synthetic'
        : opt.snapshot
          ? 'local-snapshot'
          : 'local-file',
    from: new Date(c.from).toISOString(),
    to: new Date(c.to).toISOString(),
    asOf: new Date(c.asOf).toISOString(),
    ...report,
    preflight: {
      uniqueDescriptions: texts.length,
      targetsWithText: targets.length,
    },
    usage,
    elapsedMs: Math.round(performance.now() - start),
  }
}

export async function readSnapshot(client, params) {
  const sql = await readFile(
    new URL('./price-replay-cohort.sql', import.meta.url),
    'utf8',
  )
  return (await client.query(sql, params)).rows[0].cohort
}

async function main() {
  const opt = replayOptions(process.argv.slice(2), process.env)
  let raw
  if (opt.input === '--demo') raw = demoCohort()
  else if (!opt.snapshot) {
    const file = await stat(opt.input)
    if (!file.isFile() || file.size > 8000000) throw Error('SIZE')
    raw = JSON.parse((await readFile(opt.input, 'utf8')).replace(/^\uFEFF/, ''))
  }
  const client = database()
  await client.connect()
  try {
    await client.query(
      "select extensions.similarity('a','a'), '[1]'::extensions.vector",
    )
    if (opt.snapshot) raw = await readSnapshot(client, opt.snapshot)
    const report = await replay(client, raw, opt)
    console.log(JSON.stringify(report, null, 2))
    if (report.selected?.failures) process.exitCode = 1
  } finally {
    await client.end()
  }
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  main().catch((e) => {
    console.error(
      e.message === 'LIMITS'
        ? 'Missing dedicated key or insufficient replay budget. See docs/PRICE-REPLAY.md.'
        : 'Replay failed. Check local PostgreSQL, arguments and input. See docs/PRICE-REPLAY.md.',
    )
    process.exitCode = 1
  })
}
