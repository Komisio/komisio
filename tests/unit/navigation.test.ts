import { describe, expect, it } from 'vitest'
import { can, roles } from '../../lib/platform/permissions'
import { dictionary } from '../../lib/i18n'
import {
  buildNavigation,
  currentLink,
  isActivePath,
  mobileNavigation,
  mobileCurrentPath,
} from '../../lib/platform/navigation'

describe('navigation', () => {
  it('shows pending registrations only when a scoped count was supplied', () => {
    const d = dictionary('sv')
    const navigation = (pendingRegistrations?: number) =>
      buildNavigation(d, {
        intakeEnabled: true,
        host: false,
        pendingRegistrations,
      }).flatMap((g) => g.links)
    expect(
      navigation().some((l) => l.path === '/intake/sellers/registrations'),
    ).toBe(false)
    expect(
      navigation(7).find((l) => l.path === '/intake/sellers/registrations'),
    ).toMatchObject({ label: d.selfRegistration.queue, badge: 7 })
    expect(
      navigation(0).find((l) => l.path === '/intake/sellers/registrations'),
    ).toHaveProperty('badge', 0)
    expect(
      isActivePath('/intake/sellers/registrations', '/intake/sellers'),
    ).toBe(false)
    expect(
      isActivePath(
        '/intake/sellers/registrations',
        '/intake/sellers/registrations',
      ),
    ).toBe(true)
  })
  it('lists every store page once, with the host page only for hosts', () => {
    const d = dictionary('sv')
    const groups = buildNavigation(d, { intakeEnabled: true, host: false })
    const paths = groups.flatMap((g) => g.links.map((l) => l.path))
    expect(new Set(paths).size).toBe(paths.length)
    expect(paths).toContain('/intake/accounting')
    expect(paths).toContain('/intake/purchases')
    expect(paths).not.toContain('/host')
    const hostPaths = buildNavigation(d, { intakeEnabled: true, host: true })
      .flatMap((g) => g.links)
      .map((l) => l.path)
    expect(hostPaths).toContain('/host')
    const minimal = buildNavigation(d, { intakeEnabled: false, host: false })
    expect(minimal.flatMap((g) => g.links).map((l) => l.path)).toEqual([
      '/',
      '/settings',
      '/members',
    ])
  })
  it('places Store API under Store for owners and admins, with its own active entry', () => {
    const d = dictionary('sv')
    const path = '/settings/store-api'
    for (const role of roles) {
      const groups = buildNavigation(d, {
        intakeEnabled: false,
        host: false,
        storeApi: can(role, 'storeApi.manage'),
      })
      const store = groups.find((group) => group.label === d.nav.store)
      expect(
        store?.links.some(
          (link) => link.path === path && link.label === d.storeApi.title,
        ),
      ).toBe(['owner', 'admin'].includes(role))
    }
    expect(isActivePath(path, '/settings')).toBe(false)
    expect(isActivePath(path, path)).toBe(true)
    expect(mobileCurrentPath(path, mobileNavigation(d, true))).toBe('/menu')
    expect(mobileCurrentPath(path, mobileNavigation(d, false))).toBe(
      '/settings',
    )
  })
  it('keeps the mobile bar at five entries and ends with more', () => {
    const mobile = mobileNavigation(dictionary('en'), true)
    expect(mobile).toHaveLength(5)
    expect(mobile.at(-1)?.path).toBe('/menu')
  })
  it('resolves the active link by the longest matching path', () => {
    const groups = buildNavigation(dictionary('sv'), {
      intakeEnabled: true,
      host: false,
    })
    expect(currentLink(groups, '/intake/bags/abc/inspect')?.path).toBe(
      '/intake',
    )
    expect(currentLink(groups, '/intake/accounting')?.path).toBe(
      '/intake/accounting',
    )
    expect(isActivePath('/', '/')).toBe(true)
    expect(isActivePath('/intake/items/1', '/intake')).toBe(false)
    expect(isActivePath('/intake/bags-extra', '/intake')).toBe(false)
    expect(isActivePath('/intake/items/1', '/intake/items')).toBe(true)
    expect(isActivePath('/intake/import/items', '/intake/import')).toBe(false)
    expect(currentLink(groups, '/intake/import/items')?.label).toBe(
      'Importera varor',
    )
    expect(currentLink(groups, '/intake/reception/abc')?.path).toBe(
      '/intake/operations',
    )
    expect(isActivePath('/intake/reception-extra', '/intake/operations')).toBe(
      false,
    )
  })
  it('keeps both receiving forms oriented without marking the desktop quick link', () => {
    const links = mobileNavigation(dictionary('sv'), true)
    for (const path of [
      '/intake',
      '/intake/bags/a',
      '/intake/bags/a/inspect',
    ]) {
      expect(mobileCurrentPath(path, links)).toBe('/intake/quick')
      expect(isActivePath(path, '/intake/quick')).toBe(false)
    }
    expect(mobileCurrentPath('/intake/quick', links)).toBe('/intake/quick')
    expect(mobileCurrentPath('/intake/items/a', links)).toBe('/intake/items')
    expect(mobileCurrentPath('/intake/reception/a', links)).toBe(
      '/intake/operations',
    )
    for (const path of [
      '/settings',
      '/account',
      '/members',
      '/intake/sellers',
      '/intake/accounting',
    ])
      expect(mobileCurrentPath(path, links)).toBe('/menu')
    expect(mobileCurrentPath('/', links)).toBe('/')
    const minimal = mobileNavigation(dictionary('sv'), false)
    expect(mobileCurrentPath('/members', minimal)).toBe('/members')
    expect(mobileCurrentPath('/help', minimal)).toBeNull()
  })
})
