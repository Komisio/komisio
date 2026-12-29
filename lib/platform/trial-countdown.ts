import type { Dictionary } from '../i18n'

// Only the labels and emphasis depend on the count. The database supplies
// Stockholm calendar days and decides when the trial actually ends.
export function trialLabel(h: Dictionary['plans']['hosted'], days: number) {
  if (days <= 0) return h.today
  if (days === 1) return h.oneDay
  return h.days.replace('{days}', String(days))
}

export function trialStage(days: number) {
  if (days <= 3) return 'final'
  if (days <= 14) return 'soon'
  if (days <= 30) return 'month'
  return 'early'
}

export function trialDeadline(iso: string, locale: string) {
  const end = new Date(iso)
  const timeZone = 'Europe/Stockholm'
  const date = end.toLocaleDateString(locale, { timeZone })
  const time = end.toLocaleTimeString(locale, {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  })
  return date + ' ' + time
}
