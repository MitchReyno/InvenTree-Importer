import { eventDayText } from './EventTime'
import { useMinute } from './RelativeTime'

/** The day a run of events happened on: "Today", "Yesterday" or "Fri 20 Nov". */
export function EventDay({ at, now }: { at: string; now?: number }) {
  const clock = useMinute()
  return <time dateTime={at}>{eventDayText(at, now ?? clock) ?? at}</time>
}
