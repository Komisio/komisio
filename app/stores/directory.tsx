import Link from 'next/link'
import {
  ArrowUpRight,
  ArrowLeft,
  ArrowRight,
  MapPin,
  Search,
  Store,
  Globe2,
  Navigation,
} from 'lucide-react'
import { notFound } from 'next/navigation'
import {
  dictionary,
  intlLocale,
  isLocale,
  localeNames,
  locales,
} from '@/lib/i18n'
import { requestLocale } from '@/lib/platform/request-locale'
import { directoryQuery, listStores } from '@/lib/platform/directory'
import css from './directory.module.css'

export type Query = Promise<Record<string, string | string[] | undefined>>
export async function Directory({
  query,
  route,
}: {
  query: Query
  route?: { country: string; slug: string }
}) {
  const params = await query
  const locale = isLocale(params.lang) ? params.lang : await requestLocale()
  const lang = intlLocale(locale)
  const t = dictionary(locale).findsDirectory
  const region = new Intl.DisplayNames([lang], { type: 'region' })
  const filter = directoryQuery.safeParse(
    route ?? {
      q: params.q,
      page: params.page,
      country: params.country || undefined,
    },
  )
  if (!filter.success) notFound()
  const { country, q, page } = filter.data
  const result = await listStores(filter.data).catch(() => null)
  const current = result?.stores[0]
  if (route && result && !current) notFound()
  function href(n: number, language = locale) {
    const qs = new URLSearchParams({ lang: language })
    if (!route && country) qs.set('country', country.toLowerCase())
    if (!route && q) qs.set('q', q)
    if (n > 1) qs.set('page', String(n))
    return (
      (route ? (current?.path ?? '/stores') : '/stores') + '?' + qs.toString()
    )
  }
  return (
    <main className={css.root} lang={lang}>
      <header className={css.bar}>
        <Link href={'/stores?lang=' + locale} className={css.logo}>
          <Store size={26} strokeWidth={2.2} />
          Komisio <span>Finds</span>
        </Link>
        <details className={css.languages}>
          <summary>
            <Globe2 size={17} />
            {localeNames[locale]}
          </summary>
          <nav aria-label={t.language}>
            {locales.map((l) => (
              <Link
                aria-current={l === locale ? 'true' : undefined}
                href={href(page, l)}
                lang={intlLocale(l)}
                key={l}
              >
                {localeNames[l]}
              </Link>
            ))}
          </nav>
        </details>
      </header>
      {route ? (
        <section className={css.detail}>
          <Link href={'/stores?lang=' + locale}>
            <ArrowLeft size={17} />
            {t.back}
          </Link>
          {current ? (
            <article>
              <p>
                <MapPin size={17} />
                {current.city} · {region.of(current.country)}
              </p>
              <h1 lang={current.content_language}>{current.name}</h1>
              <address lang={current.content_language}>
                {current.address}
              </address>
              <div className={css.actions}>
                <a
                  href={
                    'https://www.google.com/maps/dir/?api=1&destination=' +
                    encodeURIComponent(
                      current.address.replace(/^≈\s*/, '') +
                        ', ' +
                        current.country,
                    )
                  }
                  rel="noreferrer"
                >
                  <Navigation size={17} />
                  {t.directions}
                </a>
                <a href={current.source_url} rel="noreferrer">
                  {new URL(current.source_url).hostname ===
                  'www.openstreetmap.org'
                    ? 'OpenStreetMap'
                    : t.website}
                  <ArrowUpRight size={17} />
                </a>
              </div>
              <small>
                {t.source} {new URL(current.source_url).hostname}
              </small>
            </article>
          ) : (
            <p role="alert">{t.unavailable}</p>
          )}
        </section>
      ) : (
        <>
          <section className={css.hero}>
            <h1>{t.heading}</h1>
            <form action="/stores" method="get" role="search">
              <input type="hidden" name="lang" value={locale} />
              {country && (
                <input
                  type="hidden"
                  name="country"
                  value={country.toLowerCase()}
                />
              )}
              <Search size={20} />
              <input
                aria-label={t.placeholder}
                name="q"
                maxLength={80}
                defaultValue={q}
                placeholder={t.placeholder}
              />
              <button type="submit">
                {t.search}
                <ArrowRight size={18} />
              </button>
            </form>
            <p>{t.more}</p>
          </section>
          <section className={css.results}>
            <div className={css.caption}>
              <h2>{t.stores}</h2>
              {country ? (
                <Link
                  href={'/stores?' + new URLSearchParams({ lang: locale, q })}
                >
                  {region.of(country)} ×
                </Link>
              ) : (
                <span>{t.all}</span>
              )}
            </div>
            {!result ? (
              <p role="alert">{t.unavailable}</p>
            ) : !current ? (
              <p>{t.empty}</p>
            ) : (
              <ul>
                {result.stores.map((s) => (
                  <li key={s.id}>
                    <Link
                      className={css.entry}
                      href={s.path + '?lang=' + locale}
                    >
                      <span lang={s.content_language}>
                        <strong>{s.name}</strong>
                        <span>{s.address}</span>
                      </span>
                      <ArrowRight size={19} />
                    </Link>
                    <Link
                      className={css.country}
                      href={
                        '/stores?' +
                        new URLSearchParams({
                          lang: locale,
                          country: s.country.toLowerCase(),
                          q,
                        })
                      }
                    >
                      <MapPin size={13} />
                      {region.of(s.country)}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            <nav className={css.pages}>
              {page > 1 ? (
                <Link href={href(page - 1)}>
                  <ArrowLeft size={16} />
                  {t.previous}
                </Link>
              ) : (
                <span />
              )}
              <span>
                {t.page} {page}
              </span>
              {result?.next ? (
                <Link href={href(result.next)}>
                  {t.next}
                  <ArrowRight size={16} />
                </Link>
              ) : (
                <span />
              )}
            </nav>
          </section>
        </>
      )}
      <small>
        <a href="https://www.openstreetmap.org/copyright" rel="noreferrer">
          © OpenStreetMap contributors · ODbL
        </a>
      </small>
    </main>
  )
}
