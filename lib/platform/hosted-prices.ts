import { storeCountries } from './countries'

// Fixed monthly catalogue. No FX, profile defaults or locale-based currency.
export const hostedPrices = {
  SEK: 29900,
  NOK: 29900,
  DKK: 19800,
  EUR: 2600,
  USD: 3100,
} as const
export type HostedCurrency = keyof typeof hostedPrices
const otherEU = new Set(
  'AT BE BG CY CZ DE EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SI SK'.split(
    ' ',
  ),
)

export function hostedCurrency(country?: string | null): HostedCurrency | null {
  if (!country || !(storeCountries as readonly string[]).includes(country))
    return null
  if (country === 'SE') return 'SEK'
  if (country === 'NO') return 'NOK'
  if (country === 'DK') return 'DKK'
  return otherEU.has(country) ? 'EUR' : 'USD'
}

export function hostedPrice(country?: string | null) {
  const currency = hostedCurrency(country)
  return currency ? String(hostedPrices[currency] / 100) + ' ' + currency : null
}
