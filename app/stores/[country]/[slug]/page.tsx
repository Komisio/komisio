import { Directory, type Query } from '../../directory'
export default async function Store({
  params,
  searchParams,
}: {
  params: Promise<{ country: string; slug: string }>
  searchParams: Query
}) {
  return <Directory query={searchParams} route={await params} />
}
