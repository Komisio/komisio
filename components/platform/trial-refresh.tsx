'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'

/** Dashboard layouts persist across navigations. Read the authoritative plan
 * again at Stockholm midnight or expiry, including after a sleeping tab wakes. */
export function TrialRefresh({ at }: { at: string }) {
  const router = useRouter()
  useEffect(() => {
    const target = Date.parse(at)
    if (!Number.isFinite(target)) return
    let refreshed = false
    const refresh = () => {
      if (refreshed || document.hidden || Date.now() < target) return
      refreshed = true
      router.refresh()
    }
    const timer = window.setTimeout(
      refresh,
      Math.max(0, target - Date.now()) + 250,
    )
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('pageshow', refresh)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('pageshow', refresh)
    }
  }, [at, router])
  return null
}
