// Read reviewed JSON over stdin. The default is validation only.
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import pg from 'pg'

const text = z.string().trim().min(1)
const store = z.strictObject({
  country: z.string().regex(/^[A-Z]{2}$/),
  name: text.max(150),
  city: text.max(120),
  address: text.max(240),
  slug: text.max(120).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  content_language: text,
  time_zone: text,
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  source: text.max(64),
  source_key: text.max(200),
  source_url: z.url({ protocol: /^https$/ }),
})
const rows = z
  .array(store)
  .min(1)
  .max(10000)
  .parse(JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, '')))
const seen = new Set()
for (const row of rows) {
  if ((row.latitude === undefined) !== (row.longitude === undefined))
    throw Error('Incomplete coordinates')
  new Intl.DateTimeFormat(row.content_language, { timeZone: row.time_zone })
  if (!Intl.supportedValuesOf('currency').includes(row.currency))
    throw Error('Unsupported currency')
  for (const pair of [
    [row.country, row.slug],
    [row.source, row.source_key],
    [row.country, row.address.toLowerCase(), row.name.toLowerCase()],
  ]) {
    const key = JSON.stringify(pair)
    if (seen.has(key)) throw Error('Duplicate directory entry')
    seen.add(key)
  }
}
console.log('Verified rows:', rows.length)
if (process.argv[2] === '--apply') {
  if (!process.env.FINDS_IMPORT_URL)
    throw Error('Set FINDS_IMPORT_URL explicitly')
  const client = new pg.Client({
    connectionString: process.env.FINDS_IMPORT_URL,
  })
  await client.connect()
  try {
    await client.query('begin')
    const result = await client.query(
      'insert into komisio_private.directory_stores (country,slug,name,city,address,currency,content_language,time_zone,source,source_key,source_url,latitude,longitude,listed) ' +
        'select country,slug,name,city,address,currency,content_language,time_zone,source,source_key,source_url,latitude,longitude,true ' +
        'from jsonb_populate_recordset(null::komisio_private.directory_stores,$1::jsonb) ' +
        'on conflict(source,source_key) do update set name=excluded.name,city=excluded.city,address=excluded.address,' +
        'source_url=excluded.source_url,checked_at=now(),latitude=coalesce(excluded.latitude,directory_stores.latitude),longitude=coalesce(excluded.longitude,directory_stores.longitude) where directory_stores.country=excluded.country ' +
        'and directory_stores.currency=excluded.currency and directory_stores.content_language=excluded.content_language ' +
        'and directory_stores.time_zone=excluded.time_zone and (not directory_stores.scan_enabled or (directory_stores.address=excluded.address and (excluded.latitude is null or (excluded.latitude=directory_stores.latitude and excluded.longitude=directory_stores.longitude))))',
      [JSON.stringify(rows)],
    )
    if (result.rowCount !== rows.length)
      throw Error('Review location or market change before importing')
    await client.query('commit')
    console.log('Imported rows:', result.rowCount)
  } catch (e) {
    await client.query('rollback')
    throw e
  } finally {
    await client.end()
  }
}
