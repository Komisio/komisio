const prefix = 'shopify-photo-draft-v1:'

export function photoDraftKey(tenantId: string, scope: string, itemId: string) {
  return prefix + [tenantId, scope, itemId].join(':')
}

// Preserve other stores and unrelated tab state. On logout discard all drafts.
export function discardPhotoDrafts(tenantId?: string, keepScope?: string) {
  try {
    const match = tenantId ? prefix + tenantId + ':' : prefix
    const keep =
      tenantId && keepScope ? photoDraftKey(tenantId, keepScope, '') : null
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i)
      if (key?.startsWith(match) && !(keep && key.startsWith(keep)))
        sessionStorage.removeItem(key)
    }
  } catch {
    // Session storage is optional and may be denied by the browser.
  }
}

// Never accept a saved URL, path, or photo belonging to another item.
export function readPhotoDraft(
  raw: string | null,
  available: readonly string[],
): string[] {
  if (!raw || raw.length > 1024) return []
  try {
    const ids: unknown = JSON.parse(raw)
    if (!Array.isArray(ids) || ids.length > 20) return []
    return [
      ...new Set(
        ids.filter(
          (id): id is string =>
            typeof id === 'string' && available.includes(id),
        ),
      ),
    ]
  } catch {
    return []
  }
}

export function movePhoto(ids: readonly string[], id: string, to: number) {
  const from = ids.indexOf(id)
  if (
    from < 0 ||
    !Number.isInteger(to) ||
    to < 0 ||
    to >= ids.length ||
    to === from
  )
    return ids
  const next = ids.filter((current) => current !== id)
  next.splice(to, 0, id)
  return next
}
