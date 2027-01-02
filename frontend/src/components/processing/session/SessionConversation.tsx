import styled, { css } from 'styled-components'
import { Fragment } from 'react'
import { EventDay, motion } from '#/components/ui'
import {
  dayStarts,
  railMarks,
  shownUnder,
  type RailMark,
  type ConversationFilter,
  type ConversationItem,
} from '#/processing/session-history'
import { color, radius, space, typeVar, zIndex } from '#/theme/generated/tokens'
import type { PendingSend } from '#/processing/pending-sends'
import { ChatBubble } from './ChatBubble'
import { DeliveryMark } from './DeliveryMark'
import { ConversationRow, type ConversationRowProps } from './ConversationRow'

type Props = Omit<ConversationRowProps, 'item'> & {
  items: ConversationItem[]
  filter?: ConversationFilter
  label: string
  /** The session is working now, so its latest action carries the "now" dot. */
  working: boolean
  /** Messages being sent or just saved, shown last until a read returns them in their place. */
  pending?: readonly PendingSend[]
}

/**
 * A session's history as one conversation, oldest first, beside a rail: a dot on each of the
 * agent's actions and none on messages, a solid line between adjacent actions and a dashed one
 * across what comes between. A filter hides rows rather than removing them, so a question card's
 * unsaved answer survives switching filters.
 */
export function SessionConversation({
  items,
  filter = 'all',
  label,
  working,
  pending = NO_SENDS,
  ...row
}: Props) {
  // The rail runs through the rows a filter shows; hidden rows stay mounted with no marks.
  const shown = items.map((item) => shownUnder(item, filter))
  const visible = items.flatMap((_item, index) => (shown[index] ? [index] : []))
  const visibleMarks = railMarks(
    visible.map((index) => items[index]),
    working,
  )
  const days = row.context.daysShown
    ? dayStarts(visible.map((index) => items[index]))
    : new Map<number, string>()
  const dayAt = new Map([...days].map(([position, at]) => [visible[position], at]))
  const sentDays = row.context.daysShown ? pendingDays(pending, [...days.values()].at(-1)) : NO_DAYS
  const marks = items.map(() => NO_MARK)
  visible.forEach((index, position) => {
    // The rail breaks where a day's heading comes between two rows.
    marks[index] = days.has(position + 1)
      ? { ...visibleMarks[position], line: null }
      : visibleMarks[position]
  })

  return (
    <List aria-label={label}>
      {items.map((item, index) => (
        <Fragment key={item.id}>
          {dayAt.has(index) && (
            <Day>
              <EventDay at={dayAt.get(index)!} />
            </Day>
          )}
          <Row
            hidden={!shown[index]}
            data-rail={marks[index].action ? 'action' : undefined}
            data-line={marks[index].line ?? undefined}
            data-now={marks[index].now || undefined}
            aria-current={marks[index].now ? 'step' : undefined}
          >
            <ConversationRow item={item} {...row} />
          </Row>
        </Fragment>
      ))}
      {pending.map((send) => (
        <Fragment key={send.key}>
          {sentDays.has(send.key) && (
            <Day>
              <EventDay at={sentDays.get(send.key)!} />
            </Day>
          )}
          <Row
            aria-label={send.status === 'saved' ? 'Your message, saved' : 'Your message, sending'}
          >
            <ChatBubble
              mine
              author="You"
              text={send.text}
              pendingLabel={send.status === 'saved' ? <DeliveryMark state="sent" /> : 'Sending…'}
            />
          </Row>
        </Fragment>
      ))}
    </List>
  )
}

const NO_DAYS: ReadonlyMap<string, string> = new Map()

// TODO(#1984): a message in flight across midnight can sit under the wrong or a repeated day.
/** The sends that start a new local day after the last one the history named, by delivery key. */
function pendingDays(pending: readonly PendingSend[], lastNamed: string | undefined) {
  const starts = new Map<string, string>()
  let day = lastNamed && new Date(lastNamed).toDateString()
  for (const { key, sentAt } of pending) {
    const sent = sentAt && new Date(sentAt).toDateString()
    if (sent && sent !== day) {
      starts.set(key, sentAt)
      day = sent
    }
  }
  return starts
}

const NO_SENDS: readonly PendingSend[] = []

const NO_MARK: RailMark = { action: false, line: null, now: false }

const DOT = space[4]
const NOW_DOT = space[5]
/** The rail's centre line, and how far down a row its dot's centre sits. */
const RAIL_X = space[4]
const DOT_Y = space[5]

const List = styled.ol`
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: ${space[3]};
  min-width: 0;
`

const line = css`
  content: '';
  position: absolute;
  left: calc(${RAIL_X} - ${space[1]} / 2);
  width: ${space[1]};
  top: ${DOT_Y};
  /* Down to the next row's dot centre, across the gap between rows. */
  bottom: calc(-1 * (${space[3]} + ${DOT_Y}));
`

const Day = styled.li`
  justify-self: center;
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`

const Row = styled.li`
  position: relative;
  display: grid;
  /* A filter hides rows; the grid display above would otherwise override the attribute. */
  &[hidden] {
    display: none;
  }
  min-width: 0;
  padding-left: ${space[12]};
  &[data-line='solid']::after {
    ${line}
    background: ${color.lineStrong};
  }
  &[data-line='dashed']::after {
    ${line}
    background: repeating-linear-gradient(
      to bottom,
      ${color.lineStrong} 0 ${space[2]},
      transparent ${space[2]} ${space[4]}
    );
  }
  &[data-rail='action']::before {
    content: '';
    position: absolute;
    z-index: ${zIndex.raised};
    box-sizing: border-box;
    left: calc(${RAIL_X} - ${DOT} / 2);
    top: calc(${DOT_Y} - ${DOT} / 2);
    width: ${DOT};
    height: ${DOT};
    border-radius: ${radius.round};
    border: ${space[1]} solid ${color.muted};
    background: ${color.surface};
  }
  &[data-now]::before {
    left: calc(${RAIL_X} - ${NOW_DOT} / 2);
    top: calc(${DOT_Y} - ${NOW_DOT} / 2);
    width: ${NOW_DOT};
    height: ${NOW_DOT};
    border-color: ${color.accent};
    background: ${color.accent};
    ${motion.nowRing}
  }
`
