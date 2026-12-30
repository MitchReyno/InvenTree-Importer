import type { Pool, PoolClient, QueryConfig, QueryResult } from 'pg'
import { transaction } from './database.ts'

/** Statements whose answer can differ within one snapshot, or that do more than read. */
const NOT_KEPT =
  /\b(clock_timestamp|statement_timestamp|timeofday|random|gen_random_uuid|nextval|set_config|current_setting|pg_\w*lock\w*|pg_stat_\w+)\b/i

/** Marks a place to roll back to, or drops one: no answer or setting changes. */
const MARKS_SAVEPOINT = /^(SAVEPOINT|RELEASE)\b/i

/**
 * Runs `work` in a repeatable-read, read-only transaction that asks PostgreSQL each question once.
 * The snapshot can't change and nothing can write to it, so a statement run again with the same
 * values would get the answer it got before; it is given that answer instead. Checks shared with
 * commands then stay as they are, and only a read of many lots skips their repeats.
 *
 * Any statement that isn't a plain read (a setting, a lock, a write or a rollback) can change what
 * a later one answers, as `search_path` does, so everything kept is forgotten when one is sent.
 */
export function readTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    return work(askingOnce(client))
  })
}

type Ask = (statement: string | QueryConfig, values?: unknown[]) => Promise<QueryResult>

/** The client, keeping each answer it reads for the next time it is asked. */
function askingOnce(client: PoolClient): PoolClient {
  const answers = new Map<string, Promise<QueryResult>>()
  // The last `SET LOCAL`, in force until something that isn't a plain read may change it.
  let setting: { text: string; result: Promise<QueryResult> } | undefined

  const forget = () => {
    answers.clear()
    setting = undefined
  }

  const set = async (text: string) => {
    if (setting?.text === text) {
      return setting.result
    }
    forget()
    // Recorded as it is sent, so of two sent together the later is the one in force.
    const made = { text, result: client.query(text) }
    setting = made
    try {
      return await made.result
    } catch (error) {
      if (setting === made) {
        setting = undefined
      }
      throw error
    }
  }

  const ask: Ask = async (statement, values) => {
    const send = () => (client.query as unknown as Ask)(statement, values)

    const text = (typeof statement === 'string' ? statement : statement.text).trim()
    if (/^SET LOCAL\b/i.test(text)) {
      return set(text)
    }
    const key = questionKey(statement, values)
    if (key === undefined) {
      if (!MARKS_SAVEPOINT.test(text)) {
        forget()
      }
      return send()
    }
    const answer = answers.get(key) ?? send()
    answers.set(key, answer)
    try {
      return ownCopy(await answer)
    } catch (error) {
      // The caller may roll back to a savepoint and ask again.
      answers.delete(key)
      throw error
    }
  }

  return new Proxy(client, {
    get: (target, property) =>
      property === 'query' ? ask : (Reflect.get(target, property, target) as unknown),
  })
}

/** What identifies a read and the shape of its rows; none for a statement that isn't kept. */
function questionKey(statement: string | QueryConfig, values?: unknown[]): string | undefined {
  const config = typeof statement === 'string' ? { text: statement } : statement
  if (!/^\s*(select|with)\b/i.test(config.text) || NOT_KEPT.test(config.text)) {
    return undefined
  }
  const { rowMode } = config as { rowMode?: string }
  return JSON.stringify(
    [config.text, values ?? config.values ?? [], rowMode, config.types !== undefined],
    (_name, value: unknown) => (typeof value === 'bigint' ? { bigint: value.toString() } : value),
  )
}

/** A result with rows of its own, so one reader's change to them reaches no other. */
function ownCopy(result: QueryResult): QueryResult {
  return { ...result, rows: copied(result.rows) }
}

/** Copies arrays and plain objects, as rows and their JSON columns are; the rest is immutable. */
function copied<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(copied) as T
  }
  if (value === null || typeof value !== 'object' || !plain(value)) {
    return value
  }
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [name, copied(item as unknown)]),
  ) as T
}

function plain(value: object) {
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}
