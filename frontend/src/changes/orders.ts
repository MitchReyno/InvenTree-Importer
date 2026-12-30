import type { ManualRunDto, OrderStatus, RoundOrderDto } from '@invimport/contracts'

type Round = Pick<ManualRunDto, 'run_id' | 'round_number' | 'round_order'>
type Named = Pick<RoundOrderDto, 'pk' | 'number'>

/** The batch's order, as the rounds that made it and added to it last read it. */
export interface BatchOrder extends Omit<RoundOrderDto, 'draft_id' | 'made'> {
  made: NonNullable<RoundOrderDto['made']>
  /** The round that makes it. */
  round: Pick<ManualRunDto, 'run_id' | 'round_number'>
}

/** As InvenTree's own pages name each status. */
export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  pending: 'Pending',
  placed: 'Placed',
  on_hold: 'On hold',
  complete: 'Complete',
  cancelled: 'Cancelled',
  lost: 'Lost',
  returned: 'Returned',
  deleted: 'Deleted',
}

const ENDED: ReadonlySet<OrderStatus> = new Set(['cancelled', 'lost', 'returned', 'deleted'])

/** An order nothing more can go on, so the batch may start another. */
export const orderEnded = ({ last_read: read }: Pick<RoundOrderDto, 'last_read'>) =>
  read !== null && ENDED.has(read.status)

/** No round adds to it any more, so turning the order off and on starts another. */
export const orderSpent = (order: Pick<BatchOrder, 'made' | 'last_read'>) =>
  order.made === 'kept' || order.made === 'gone' || orderEnded(order)

/** InvenTree still waits for something on it. */
export const orderOpen = ({ last_read: read }: Pick<RoundOrderDto, 'last_read'>) =>
  read !== null && read.status !== 'complete' && !ENDED.has(read.status)

export const orderPath = (pk: string) => `web/purchasing/purchase-order/${pk}/`

/** Its number in InvenTree, else its record there. */
export const orderName = ({ pk, number }: Named, unnamed = 'this batch’s order') =>
  number ?? (pk ? `Order #${pk}` : unnamed)

const latest = (a: RoundOrderDto, b: RoundOrderDto) =>
  (a.last_read?.read_at ?? '').localeCompare(b.last_read?.read_at ?? '')

/** Whether no other round of the same order has read it since this one did. */
export const readLatest = (order: RoundOrderDto, rounds: readonly Round[]) =>
  rounds.every(
    ({ round_order: other }) =>
      other?.draft_id !== order.draft_id || other.pk !== order.pk || latest(other, order) <= 0,
  )

/** The order the settings' `draft_id` names, or null while no round makes or made it. */
export function batchOrder(rounds: readonly Round[], draftId: string): BatchOrder | null {
  const sharing = rounds.filter(({ round_order: order }) => order?.draft_id === draftId)
  const maker = sharing
    .filter(({ round_order: order }) => order!.made && order!.made !== 'not_made')
    .sort((a, b) => Number(a.round_number) - Number(b.round_number))
    .at(-1)
  if (!maker) {
    return null
  }
  const { made, pk, number } = maker.round_order!
  // A later round adds to the same record, and may have looked at it since.
  const reads = sharing.map(({ round_order: order }) => order!).filter((order) => order.pk === pk)
  const read = pk ? reads.sort(latest).at(-1) : undefined
  return {
    made: made!,
    pk,
    number: read?.number ?? number,
    last_read: read?.last_read ?? null,
    round: { run_id: maker.run_id, round_number: maker.round_number },
  }
}

/** Whether what the order was made with can't change, nor the batch leave it while it is open. */
export const holdsSettings = ({ made }: Pick<BatchOrder, 'made'>) =>
  made === 'made' || made === 'unknown' || made === 'waiting'
