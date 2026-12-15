import { EventEmitter } from 'node:events'

import type { Pool, PoolClient, QueryResult } from 'pg'

/** What a route answers: rows, or a full result; throw to fail the query. */
type Answer = readonly unknown[] | { rows: readonly unknown[]; rowCount?: number }

/** One statement the fake knows: text containing `match`, or text `match` tests true. */
export type Route = {
  match: string | RegExp
  reply: (values: readonly unknown[], text: string) => Answer | Promise<Answer>
}

export type Query = { text: string; values: readonly unknown[]; on: 'pool' | number }

function matches(route: Route, text: string) {
  return typeof route.match === 'string' ? text.includes(route.match) : route.match.test(text)
}

function result(answer: Answer): QueryResult {
  const rows = Array.isArray(answer) ? answer : (answer as { rows: unknown[] }).rows
  const rowCount = Array.isArray(answer)
    ? rows.length
    : ((answer as { rowCount?: number }).rowCount ?? rows.length)
  return { rows: [...rows], rowCount, command: '', oid: 0, fields: [] } as QueryResult
}

function statement(text: string | { text: string; values?: unknown[] }, values?: unknown[]) {
  return typeof text === 'string'
    ? { text, values: values ?? [] }
    : { text: text.text, values: text.values ?? values ?? [] }
}

/**
 * A `pg` pool for unit tests. It answers only the statements its routes name, first match wins,
 * and rejects any other with `fake_pool_unknown_sql`, also kept in `unknown` so a caller that
 * swallows the error cannot hide it. It records every query, connect and release.
 */
export function fakePool(routes: readonly Route[], { max = 10 }: { max?: number } = {}) {
  const queries: Query[] = []
  const unknown: string[] = []
  const releases: { client: number; discarded: boolean | Error | undefined }[] = []
  const clients: (PoolClient & EventEmitter)[] = []

  async function run(
    on: Query['on'],
    text: string | { text: string; values?: unknown[] },
    values?: unknown[],
  ) {
    const query = { ...statement(text, values), on }
    queries.push(query)
    const route = routes.find((candidate) => matches(candidate, query.text))
    if (!route) {
      unknown.push(query.text)
      throw new Error(`fake_pool_unknown_sql: ${query.text}`)
    }
    return result(await route.reply(query.values, query.text))
  }

  const pool = Object.assign(new EventEmitter(), {
    options: { max },
    query: (text: string | { text: string; values?: unknown[] }, values?: unknown[]) =>
      run('pool', text, values),
    connect: async () => {
      const index = clients.length
      const client = Object.assign(new EventEmitter(), {
        query: (text: string | { text: string; values?: unknown[] }, values?: unknown[]) =>
          run(index, text, values),
        release: (discarded?: boolean | Error) => {
          releases.push({ client: index, discarded })
        },
      }) as unknown as PoolClient & EventEmitter
      clients.push(client)
      return client
    },
    end: async () => undefined,
  })
  // Defined on the pool itself: `Object.assign` would copy the getter's first value.
  Object.defineProperty(pool, 'totalCount', { get: () => clients.length })

  return { pool: pool as unknown as Pool, queries, unknown, releases, clients }
}
