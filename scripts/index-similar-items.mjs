// Run with node --import tsx outside web requests, under a dedicated DB login.
import pg from 'pg'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { setTimeout as pause } from 'node:timers/promises'
import { embedItems } from '../lib/assistance/item-embeddings.ts'
import { similarEnabled } from '../lib/engine/similar-items.ts'

const flags = process.argv.slice(2)
const watch = flags.includes('--watch')
const embed = flags.includes('--embed')
const env = process.env
const key = env.KOMISIO_EMBEDDING_KEY?.trim()
const tenant = env.KOMISIO_INDEX_TENANT
const database = env.KOMISIO_INDEX_DATABASE_URL
const pageSchema = z.object({
  cursor: z.uuid().nullable(),
  scanned: z.number().int().min(0).max(24),
  pending: z.number().int().min(0).max(24),
  jobs: z.array(z.object({ id: z.uuid(), text: z.string().max(512) })).max(24),
})

export async function sweep(client, { tenant, embed, key, transport = fetch }) {
  if (!z.uuid().safeParse(tenant).success || (embed && !key))
    throw Error('CONFIG')
  const stats = { scanned: 0, waiting: 0, indexed: 0, tokens: 0, errors: 0 }
  let cursor = null
  do {
    const { rows } = await client.query(
      'select komisio_private.similar_page($1,$2,$3) as page',
      [tenant, cursor, embed && stats.errors === 0],
    )
    const page = pageSchema.parse(rows[0].page)
    stats.scanned += page.scanned
    stats.waiting += page.pending
    if (page.jobs.length) {
      // A failure leaves the text index usable. No immediate paid retry.
      try {
        const response = await embedItems(
          page.jobs.map((j) => j.text),
          key,
          AbortSignal.timeout(20000),
          transport,
        )
        stats.tokens += response.tokens
        for (const [i, job] of page.jobs.entries()) {
          const { rows } = await client.query(
            'select komisio_private.similar_finish($1,$2,$3,$4) as ok',
            [tenant, job.id, job.text, JSON.stringify(response.vectors[i])],
          )
          if (rows[0].ok) {
            stats.indexed++
            stats.waiting--
          }
        }
      } catch {
        stats.errors++
        // Avoid a sequence of failing provider calls. Continue the lexical pass.
      }
    }
    cursor = page.cursor
    if (page.scanned < 24 || !cursor) break
    await pause(75)
  } while (true)
  return stats
}

async function main() {
  if (
    flags.some((f) => !['--embed', '--watch'].includes(f)) ||
    !database ||
    !similarEnabled(tenant) ||
    (embed && (!key || env.KOMISIO_RECEPTION_AI_PROVIDER !== 'openai'))
  )
    throw Error('CONFIG')
  const client = new pg.Client({
    connectionString: database,
    connectionTimeoutMillis: 10000,
    statement_timeout: 20000,
  })
  client.on('error', () => {
    console.error('Index database disconnected')
    process.exit(1)
  })
  try {
    await client.connect()
    const lock = await client.query(
      "select pg_try_advisory_lock(hashtextextended('similar:'||$1::text,0)) as ok",
      [tenant],
    )
    if (!lock.rows[0].ok) throw Error('BUSY')
    do {
      const stats = await sweep(client, { tenant, embed, key })
      console.log(JSON.stringify(stats))
      if (stats.errors && !watch) process.exitCode = 1
      if (watch) await pause(900000)
    } while (watch)
  } finally {
    await client.end()
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    console.error(
      'Index unavailable. Check tenant assignment, worker configuration and database availability.',
    )
    process.exitCode = 1
  })
