/** One response of a list read: the total it states and the rows it brought. */
export interface ListPage<Row> {
  count: number
  rows: readonly Row[]
}

/** The Part a Part-scoped list's rows must all belong to: InvenTree's model name and the id. */
export interface ListScope {
  model: string
  id: string
}

/** Whether a list is proved complete, so a row it lacks is absent, or its completeness unknown. */
export type ListProof<Row> = { kind: 'complete'; rows: Row[] } | { kind: 'unknown' }

/**
 * The one test of a list read's completeness, behind every proof of absence: Match's searches and
 * gap checks, pass 3 and the executor's re-read before an expected-empty write. A list is complete
 * only as exactly one response, with a stable total, whose rows are as many as it states, each
 * once, and, for a Part-scoped read, each the scoped Part's. Offset pages can shift between
 * requests, and a malformed response can repeat a row over another, so anything else is unknown.
 */
export function proveCompleteList<
  Row extends { pk: string; model_type?: string; model_id?: string },
>(pages: readonly ListPage<Row>[], scope: ListScope | null): ListProof<Row> {
  const first = pages[0]
  if (!first || pages.some((page) => page.count !== first.count)) {
    return { kind: 'unknown' }
  }
  if (pages.length !== 1 || first.rows.length !== first.count) {
    return { kind: 'unknown' }
  }
  const pks = new Set(first.rows.map((row) => row.pk))
  if (pks.size !== first.rows.length) {
    return { kind: 'unknown' }
  }
  const scoped =
    scope === null ||
    first.rows.every((row) => row.model_type === scope.model && row.model_id === scope.id)
  return scoped ? { kind: 'complete', rows: [...first.rows] } : { kind: 'unknown' }
}
