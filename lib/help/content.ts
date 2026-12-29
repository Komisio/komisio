import { helpContent, helpTopics } from './content.generated'
import type { HelpContent } from './content-types'

export type LocalizedHelp = HelpContent & {
  sourceLocale: string
  fallback: boolean
}
export type HelpCatalog = Record<string, LocalizedHelp>
/** Help alone falls back to English; the product dictionary policy is unchanged. */
export function helpArticle(
  locale: string,
  topic: string,
): LocalizedHelp | null {
  if (!Object.hasOwn(helpContent, topic)) return null
  const translations = helpContent[topic]
  const article = translations?.[locale] ?? translations?.en
  if (!article) return null
  return {
    ...article,
    sourceLocale: translations[locale] ? locale : 'en',
    fallback: !translations[locale],
  }
}
export function helpCatalog(locale: string, role?: string): HelpCatalog {
  return Object.fromEntries(
    helpTopics.map((topic) => {
      const article = helpArticle(locale, topic)!
      if (!role || role === 'owner' || role === 'admin') return [topic, article]
      const taskLinks = article.taskLinks.filter(({ href }) => {
        if (
          href.startsWith('/settings#policy-section-') ||
          href.startsWith('/intake/import')
        )
          return false
        if (role !== 'readonly') return true
        return ![
          '/intake/quick',
          '/intake/sellers/new',
          '/intake/sales#sales-manual',
          '/intake#bag-receiving',
          '/intake/purchases#purchases-new',
        ].includes(href)
      })
      return [topic, { ...article, taskLinks }]
    }),
  )
}
