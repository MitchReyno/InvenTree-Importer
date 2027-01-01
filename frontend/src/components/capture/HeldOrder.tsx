import type { ReactNode } from 'react'
import type { CaptureSettingsIntentDto } from '@invimport/contracts'
import {
  holdsSettings,
  orderEnded,
  orderName,
  orderPath,
  ORDER_STATUS_LABELS,
  type BatchOrder,
} from '#/changes/orders'
import { EventTime, KeyValue, Link, Small, TargetLink } from '#/components/ui'
import { useTargetNavigation } from '#/header/useTargetNavigation'
import { batchHref } from '#/navigation/batch-route'

type Props = {
  batchId: string
  order: BatchOrder
  /** The number and date the order was made with. */
  settings: CaptureSettingsIntentDto['order']
}

const START_ANEW = 'Turn this off, then on, to start a new one.'

/** Why the settings an order was made with are text here, or why this one is no use any more. */
function standing(order: BatchOrder, round: ReactNode, link: ReactNode) {
  if (order.made === 'kept') {
    return (
      <>
        You kept {link} as InvenTree has it, though it isn’t what this batch asked for, so nothing
        more goes on it. {START_ANEW}
      </>
    )
  }
  if (order.made === 'gone' || orderEnded(order)) {
    const status = order.last_read && ORDER_STATUS_LABELS[order.last_read.status].toLowerCase()
    return (
      <>
        {link} is {status ?? 'deleted'} in InvenTree, so nothing more goes on it. {START_ANEW}
      </>
    )
  }
  if (order.made === 'waiting') {
    return (
      <>
        {round} makes this order and hasn’t yet. What it is made with can’t change unless that round
        ends without making it.
      </>
    )
  }
  if (order.made === 'unknown') {
    return (
      <>It isn’t known yet whether InvenTree has this order. {round} shows what can settle it.</>
    )
  }
  return <>What an order was made with can’t change here.</>
}

const plain = (label: string, value: string, content?: ReactNode) =>
  ({ label, value, content, state: 'plain' }) as const

/** The batch's order once a round makes it: how it stands in InvenTree, and what it was made with. */
export function HeldOrder({ batchId, order, settings }: Props) {
  const base = useTargetNavigation()
  const { pk, last_read: read, round } = order
  const name = orderName(order, 'The order')
  const link = pk ? (
    <TargetLink base={base} path={orderPath(pk)}>
      {name}
    </TargetLink>
  ) : (
    name
  )
  const roundLink = (
    <Link href={batchHref(batchId, { tab: 'changes', view: 'added', runId: round.run_id })}>
      Round {round.round_number}
    </Link>
  )
  const { reference, purchase_date: date } = settings
  const madeDay = order.made === 'made' ? 'The day it was made' : 'The day it is made'

  return (
    <>
      <Small role="status">{standing(order, roundLink, link)}</Small>
      {holdsSettings(order) && (
        <KeyValue
          rows={[
            ...(pk ? [plain('Order', name, link)] : []),
            ...(read
              ? [
                  plain(
                    'Status when last read',
                    ORDER_STATUS_LABELS[read.status],
                    <>
                      {ORDER_STATUS_LABELS[read.status]} · <EventTime at={read.read_at} />
                    </>,
                  ),
                ]
              : []),
            plain('Order number', reference.mode === 'manual' ? reference.value : 'None sent'),
            plain('Purchase date', date.mode === 'manual' ? date.value : madeDay),
          ]}
        />
      )}
    </>
  )
}
