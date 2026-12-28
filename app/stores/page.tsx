import { Directory, type Query } from './directory'
import { requestLocale } from '@/lib/platform/request-locale'
import { dictionary, isLocale } from '@/lib/i18n'
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Query
}) {
  const { lang } = await searchParams
  return {
    title: dictionary(isLocale(lang) ? lang : await requestLocale())
      .findsDirectory.title,
  }
}
export default function Stores({ searchParams }: { searchParams: Query }) {
  return <Directory query={searchParams} />
}
