import { it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { HostScanUsage } from '@/components/platform/host-scan-usage'
import { dictionary } from '@/lib/i18n'
import type { ScanDay } from '@/lib/engine/scan-usage'

const row: ScanDay = {
  day: '2026-12-21',
  account: 'f00000000001',
  purpose: 'wardrobe',
  model: 'gpt-5.4-mini',
  calls: 2,
  completed: 1,
  images: 4,
  input: 8000,
  output: 400,
  cached: 1024,
  unknown: 1,
  list: 7800000,
  saved: 691200,
}
const d = dictionary('sv').scanUsage
function view(rows: ScanDay[] | null) {
  return renderToStaticMarkup(
    createElement(HostScanUsage, { rows, d, locale: 'sv-SE' }),
  )
}
it('reports costs of metered attempts per successful scan and flags missing cache counts', () => {
  const html = view([row])
  expect(html).toContain('69,5241 SEK')
  expect(html).toContain(d.unknown)
  expect(html).toContain(d.wardrobe)
  expect(view([{ ...row, completed: 0 }])).not.toMatch(/NaN|Infinity/)
})
it('distinguishes no measurements from an unavailable dashboard', () => {
  expect(view(null)).toContain(d.error)
  expect(view([])).toContain(d.empty)
})
