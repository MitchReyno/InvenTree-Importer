import type { ManualPrepareScopeDto, ManualPreviewDto } from '@invimport/contracts'

/** The operator's ticks for the batch's order. The server decides any that is left out. */
export type OrderChoices = Pick<ManualPrepareScopeDto, 'finishes_order' | 'attaches_archive'>
type Shown = Pick<ManualPreviewDto, 'order_plan' | 'evidence_archive' | 'remaining_lot_ids'> | null

/** Every tick a preparation shows, to prepare the same lots again with one of them changed. */
export function shownChoices(shown: Shown): OrderChoices {
  const finishes = shown?.order_plan?.finishes
  const archive = shown?.evidence_archive
  return {
    ...(finishes?.offered ? { finishes_order: finishes.chosen } : {}),
    ...(archive ? { attaches_archive: archive.chosen } : {}),
  }
}

/** What another choice of lots keeps: each tick the operator took off, now or before it was shown. */
export function keptChoices(shown: Shown, said: OrderChoices): OrderChoices {
  const { finishes_order: finishes, attaches_archive: attaches } = shownChoices(shown)
  // The server itself leaves an order open while there are lots still to come.
  const leftOpen = finishes === false && !shown!.remaining_lot_ids.length
  return {
    ...((said.finishes_order ?? !leftOpen) ? {} : { finishes_order: false }),
    ...((said.attaches_archive ?? attaches ?? true) ? {} : { attaches_archive: false }),
  }
}
