import type { SessionHistoryEntryDto } from '@invimport/contracts'
import { Link } from '#/components/ui'
import type { HistoryContext } from '#/components/processing/history/HistoryLink'
import { sessionPageHref } from '#/navigation/batch-route'
import { inboxRowJob } from '#/processing/pending-sends'
import { DeliveryMark, deliveryOf } from './DeliveryMark'

type Input = Exclude<SessionHistoryEntryDto, { who: 'agent' }>

/** Where the operator's message stands: sent, delivered, read, moved or never confirmed read. */
export function ChatDelivery({ entry, context }: { entry: Input; context: HistoryContext }) {
  // A lot of the session has its own later sessions, so a move is followed through that lot.
  const jobId = inboxRowJob(entry.id) ?? context.jobId

  const session = (attemptId: string, text: string) => (
    <Link href={sessionPageHref(context.batchId, context.step, jobId, attemptId)}>{text}</Link>
  )

  return (
    <>
      {entry.moved_from && (
        <span>
          Start fresh moved this here from {session(entry.moved_from, 'an earlier session')}
        </span>
      )}
      {entry.moved_to && (
        <span>Start fresh moved this, unread, to {session(entry.moved_to, 'a new session')}</span>
      )}
      {entry.moved_to === null && (
        <span>Start fresh moved this, unread; the new session will get it</span>
      )}
      {entry.undelivered === 'not_delivered' && (
        <span>Not delivered: the session stopped or moved on first</span>
      )}
      {entry.undelivered === 'unconfirmed' && (
        <span>Not confirmed: the session was given this but stopped before saying it read it</span>
      )}
      {!entry.undelivered && entry.moved_to === undefined && (
        <DeliveryMark state={deliveryOf(entry)} />
      )}
    </>
  )
}
