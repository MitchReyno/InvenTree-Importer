import { useMinute } from './RelativeTime'

/** The hour and minute in the locale's own 12- or 24-hour clock. */
const CLOCK: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }
const DATE: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }
const FULL: Intl.DateTimeFormatOptions = { dateStyle: 'full', timeStyle: 'medium' }
const TODAY = 'Today '
const DAY_NAMES: ReadonlySet<string> = new Set(['Today', 'Yesterday'])

function sameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

function readable(at: string) {
  const time = Date.parse(at)
  return Number.isNaN(time) ? null : new Date(time)
}

/**
 * "Today 13:35", "Yesterday 23:56" or "Fri 20 Nov · 21:09", with the year outside the current
 * one; null for an unreadable time. Days are the viewer's local calendar days.
 */
export function eventTimeText(at: string, now: number, locale?: string) {
  const day = eventDayText(at, now, locale)
  if (day === null) {
    return null
  }
  return `${day}${DAY_NAMES.has(day) ? ' ' : ' · '}${eventClockText(at, locale)}`
}

/** The time of day alone, where the day is already shown; null for an unreadable time. */
export function eventClockText(at: string, locale?: string) {
  const event = readable(at)
  return event ? new Intl.DateTimeFormat(locale, CLOCK).format(event) : null
}

/** "Today", "Yesterday" or "Fri 20 Nov", with the year outside the current one. */
export function eventDayText(at: string, now: number, locale?: string) {
  const event = readable(at)
  if (!event) {
    return null
  }
  const today = new Date(now)
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  if (sameDay(event, today)) {
    return 'Today'
  }
  if (sameDay(event, yesterday)) {
    return 'Yesterday'
  }

  const options =
    event.getFullYear() === today.getFullYear() ? DATE : { ...DATE, year: 'numeric' as const }
  return new Intl.DateTimeFormat(locale, options).format(event).replaceAll(',', '')
}

/** The full date and time with seconds, for hover and assistive technology. */
export function eventTimeTitle(at: string, locale?: string) {
  const event = readable(at)
  return event ? new Intl.DateTimeFormat(locale, FULL).format(event) : null
}

/**
 * An event's time, saying which day it was; the exact instant is its machine value and title.
 * `clockToday` drops "Today" where a sentence reads "loaded at 13:12", and `clockOnly` drops any
 * day, where a list already shows it.
 */
export function EventTime({
  at,
  now,
  clockToday = false,
  clockOnly = false,
}: {
  at: string
  now?: number
  clockToday?: boolean
  clockOnly?: boolean
}) {
  const clock = useMinute()
  const dated = clockOnly ? null : eventTimeText(at, now ?? clock)
  const timeAlone = clockOnly || (clockToday && dated?.startsWith(TODAY))
  const text = timeAlone ? eventClockText(at) : dated
  const title = eventTimeTitle(at)

  return (
    <time dateTime={at} title={title ?? undefined}>
      {text ?? at}
    </time>
  )
}
