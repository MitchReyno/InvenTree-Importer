import type { QueryResult, QueryResultRow } from 'pg'

/** Anything a repository can run a statement on: a pool, a client, or a wrapper that guards each call. */
export interface Statements {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>
}
