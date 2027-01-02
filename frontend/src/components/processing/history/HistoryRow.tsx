import styled from 'styled-components'
import { EventTime, Link } from '#/components/ui'
import { sessionPageHref } from '#/navigation/batch-route'
import type { HistoryItem } from '#/processing/session-history'
import { space } from '#/theme/generated/tokens'
import { HistoryEntry } from './HistoryEntry'
import type { HistoryContext } from './HistoryLink'
import {
  HistoryDetails,
  HistoryLine,
  HistoryRows,
  HistoryText,
  HistoryTime,
} from '#/components/processing/history-row-styles'

/** One row of a history list: an entry, a group that expands to its entries, or a folded line. */
export function HistoryRow({ item, context }: { item: HistoryItem; context: HistoryContext }) {
  switch (item.kind) {
    case 'entry':
      return <HistoryEntry entry={item.entry} context={context} />
    case 'group': {
      const nested = entryContext(item.entries, context)
      return (
        <HistoryDetails $input={false}>
          <summary>
            <HistoryText>{item.summary}</HistoryText>
            <HistoryTime>
              <EventTime
                at={item.entries[item.entries.length - 1].at}
                clockOnly={context.daysShown}
              />
            </HistoryTime>
          </summary>
          <Nested>
            {item.entries.map((entry) => (
              <li key={entry.id}>
                <HistoryEntry entry={entry} context={nested} />
              </li>
            ))}
          </Nested>
        </HistoryDetails>
      )
    }
    case 'elided':
      return (
        <HistoryLine $input={false}>
          <HistoryText>
            {item.summary} ·{' '}
            <Link
              href={sessionPageHref(
                context.batchId,
                context.step,
                context.jobId,
                context.attemptId ?? null,
              )}
            >
              see full session
            </Link>
          </HistoryText>
        </HistoryLine>
      )
  }
}

/** The list shows the day of a group's latest entry only, so entries over midnight keep theirs. */
function entryContext(entries: readonly { at: string }[], context: HistoryContext) {
  if (!context.daysShown) {
    return context
  }
  const days = new Set(entries.map(({ at }) => new Date(at).toDateString()))
  return days.size > 1 ? { ...context, daysShown: undefined } : context
}

const Nested = styled(HistoryRows)`
  margin-top: ${space[3]};
  padding-left: ${space[5]};
`
