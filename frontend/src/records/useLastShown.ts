import { useState } from 'react'

/** A row as a read last gave it; `current` is false once a later read left it out. */
export interface LastShown<Row> {
  row: Row
  current: boolean
}

/**
 * The rows of `source`, then those an earlier one had and this one hasn't. An editor's draft lives
 * in its component, so a row with an unsaved one must still be rendered after a read drops it.
 * The caller shows only the left-out rows it needs. `rowsOf` and `keyOf` must be pure.
 */
export function useLastShown<Source, Row>(
  source: Source,
  rowsOf: (source: Source) => readonly Row[],
  keyOf: (row: Row) => string,
): readonly LastShown<Row>[] {
  const [last, setLast] = useState(() => ({ source, shown: lastShown([], rowsOf(source), keyOf) }))
  if (last.source === source) {
    return last.shown
  }
  const shown = lastShown(last.shown, rowsOf(source), keyOf)
  setLast({ source, shown })
  return shown
}

function lastShown<Row>(
  before: readonly LastShown<Row>[],
  rows: readonly Row[],
  keyOf: (row: Row) => string,
): LastShown<Row>[] {
  const keys = new Set(rows.map(keyOf))
  return [
    ...rows.map((row) => ({ row, current: true })),
    ...before
      .filter(({ row }) => !keys.has(keyOf(row)))
      .map(({ row }) => ({ row, current: false })),
  ]
}
