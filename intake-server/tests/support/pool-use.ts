import { inspect } from 'node:util'
import type { Pool, PoolClient, QueryConfig } from 'pg'

/** What `work` asks of the pool: every statement with its values, and the connections it held at once. */
export async function poolUse(pool: Pool, work: () => Promise<unknown>) {
  const sent: string[] = []
  let held = 0
  let mostHeld = 0
  const connect = pool.connect.bind(pool)
  pool.connect = (async () => {
    // Counted from the request, so one still waiting for a connection counts too.
    held += 1
    mostHeld = Math.max(mostHeld, held)
    const client = await connect()
    const query = client.query
    client.query = ((statement: string | QueryConfig, values?: unknown[]) => {
      const { text, values: own = [] } =
        typeof statement === 'string' ? { text: statement } : statement
      sent.push(inspect([text, values ?? own], { depth: null, maxStringLength: null }))
      return (query as (...args: unknown[]) => unknown).call(client, statement, values)
    }) as PoolClient['query']
    const release = client.release.bind(client)
    client.release = (error) => {
      held -= 1
      client.query = query
      client.release = release
      release(error)
    }
    return client
  }) as Pool['connect']
  try {
    await work()
  } finally {
    pool.connect = connect
  }
  return { sent, mostHeld }
}
