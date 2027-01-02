import { expect, test } from 'vitest'
import {
  authenticators,
  mayEnroll,
  nextAuthenticatorName,
} from '../../lib/platform/authenticators'
const first = {
  id: 'first',
  friendly_name: 'Komisio',
  factor_type: 'totp',
  status: 'verified',
  created_at: '2025-01-01',
  updated_at: '2025-01-01',
} as const
const second = {
  ...first,
  id: 'second',
  created_at: '2026-03-01',
  friendly_name: 'Komisio 2',
}
test('only verified authenticators appear in stable enrollment order', () => {
  expect(authenticators({})).toEqual([])
  expect(
    authenticators({
      factors: [
        second,
        { ...first, status: 'unverified', id: 'pending' },
        first,
        { ...first, factor_type: 'phone', id: 'other' },
      ],
    }),
  ).toEqual(['first', 'second'])
  expect(
    nextAuthenticatorName({
      factors: [first, { ...second, status: 'unverified' }],
    }),
  ).toBe('Komisio 3')
})
test('additional enrollment requires a current matching factor and an opted-in higher assurance session', () => {
  for (const level of [null, undefined])
    expect(mayEnroll([], [], false, level)).toBe(false)
  expect(mayEnroll([], [], false, 'aal1')).toBe(true)
  expect(mayEnroll(['one'], ['one'], true, 'aal2')).toBe(true)
  for (const level of ['aal1', undefined])
    expect(mayEnroll(['one'], ['one'], true, level)).toBe(false)
  expect(mayEnroll(['one'], ['one'], false, 'aal2')).toBe(false)
  expect(mayEnroll(['other'], ['one'], true, 'aal2')).toBe(false)
  expect(mayEnroll([], ['one'], true, 'aal2')).toBe(false)
  expect(mayEnroll(['one', 'two'], ['one', 'two'], true, 'aal2')).toBe(false)
})
