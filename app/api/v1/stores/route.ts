import { directoryQuery, listStores } from '@/lib/platform/directory'
export async function GET(request: Request) {
  const query = directoryQuery.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  )
  if (!query.success)
    return Response.json({ error: 'INVALID_QUERY' }, { status: 400 })
  try {
    return Response.json(await listStores(query.data), {
      headers: { 'Cache-Control': 'public, max-age=60' },
    })
  } catch {
    return Response.json({ error: 'DIRECTORY_UNAVAILABLE' }, { status: 503 })
  }
}
