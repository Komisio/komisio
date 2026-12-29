import type { HelpCatalog } from './content'

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase()
    .trim()
    .replace(/\s+/g, ' ')

const tasks = [
  'getting-started',
  'receiving',
  'sellers-agreements',
  'store-policy',
  'items-lifecycle',
  'sales-day-close',
  'payouts-settlements',
]
const terms: Record<string, Record<string, string[]>> = {
  sv: {
    'getting-started': [
      'kom igång',
      'komma igång',
      'börja',
      'första stegen',
      'ny butik',
      'skapa butik',
      'importera',
      'importera säljare',
    ],
    receiving: [
      'första varan',
      'registrera vara',
      'registrera varor',
      'lägg till vara',
      'lägga till en vara',
      'inlämning',
      'påbörjad',
      'påbörjad inlämning',
      'hitta en påbörjad inlämning',
      'fortsätt en inlämning',
      'påse',
      'fortsätta',
      'ta emot',
    ],
    'sellers-agreements': [
      'säljare',
      'inlämnare',
      'lägga till säljare',
      'ny säljare',
      'registrera säljare',
      'avtal',
      'säljaravtal',
    ],
    'store-policy': [
      'provision',
      'kommission',
      'butikspolicy',
      'moms',
      'momshantering',
      'säljarens andel',
    ],
    'items-lifecycle': ['lager', 'lagret', 'befintligt lager', 'säljperiod'],
    'sales-day-close': [
      'sälja',
      'sälja en vara',
      'första försäljningen',
      'försäljning',
      'såld',
      'dagsavslut',
      'kvitto',
    ],
    'payouts-settlements': ['utbetalning', 'betala säljare', 'saldo'],
  },
  en: {
    'getting-started': ['getting started', 'get started', 'new store'],
    receiving: ['first item', 'register item', 'add item', 'resume a drop-off'],
    'sellers-agreements': ['add seller', 'consignor'],
    'store-policy': ['commission', 'vat', 'tax settings'],
    'sales-day-close': ['first sale', 'sell an item', 'sold'],
    'payouts-settlements': ['payout', 'balance'],
  },
  no: { receiving: ['fortsett en innlevering'] },
  dk: { receiving: ['fortsæt en indlevering'] },
  fi: { receiving: ['jatka vastaanottoa'] },
  de: { receiving: ['setze eine Annahme fort'] },
  es: { receiving: ['retoma una entrega'] },
  it: { receiving: ['riprendi una consegna'] },
}

/** Selected locale only. No query leaves the browser. Preserve phrase matches and allow words in a different order. */
export function searchHelp(articles: HelpCatalog, query: string) {
  const needle = normalize(query)
  const titles = Object.keys(articles).filter(
    (topic) => normalize(articles[topic].title) === needle,
  )
  if (needle && titles.length) return titles
  const words = needle.split(' ')
  const score = (topic: string) => {
    if (!needle) return 1
    const a = articles[topic]
    if (
      terms[a.sourceLocale]?.[topic]?.some((term) => normalize(term) === needle)
    )
      return 6
    if (normalize(a.title).includes(needle)) return 4
    if (normalize(a.summary).includes(needle)) return 3
    const text = normalize([a.title, a.summary, a.text].join(' '))
    if (text.includes(needle)) return 2
    return words.every((w) => text.includes(w)) ? 1 : 0
  }
  return Object.keys(articles)
    .map((topic) => ({
      topic,
      score: score(topic),
      priority: tasks.includes(topic) ? tasks.indexOf(topic) : tasks.length,
    }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.priority - b.priority)
    .map((r) => r.topic)
}
