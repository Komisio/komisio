// Extract factual locations only from a reviewed copy of https://www.myrorna.se/butiker/
import { readFileSync } from 'node:fs'
const html = readFileSync(0, 'utf8')
const rows = []
const entries = html.matchAll(
  /<div class="stores-list__item" data-city="[^"]+">\s*<a href="([^"]+)">\s*<h2>([^<]+)<\/h2>\s*<\/a>\s*<p>\s*([^<]+)<br/g,
)
for (const [, url, heading, line] of entries) {
  const u = new URL(url)
  if (
    u.origin !== 'https://www.myrorna.se' ||
    !u.pathname.startsWith('/butiker/') ||
    /[&<>]/.test(heading + line)
  )
    throw Error('Review source format')
  const name = heading.startsWith('Myrorna ') ? heading : 'Myrorna ' + heading
  const address = line.trim().replace(/\s+/g, ' ')
  const slug = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-$/, '')
  const city = address
    .split(',')
    .at(-1)
    .trim()
    .replace(/^\d{3} ?\d{2} /, '')
  rows.push({
    country: 'SE',
    currency: 'SEK',
    content_language: 'sv-SE',
    time_zone: 'Europe/Stockholm',
    source: 'myrorna-se',
    source_key: u.pathname,
    source_url: u.href,
    slug,
    name,
    address,
    city,
  })
}
if (
  !rows.length ||
  rows.length !== html.split('class="stores-list__item"').length - 1
)
  throw Error('Incomplete source, check the store locator')
console.log(JSON.stringify(rows, null, 2))
