import type { Pool, PoolClient } from 'pg'

/** The lineage's latest-session read, which a wake makes first to plan and again under its locks. */
export const PLAN_READ = '"processing_attempt"."number" DESC'

/**
 * A pool whose transactions run `landing` once, right after the first query whose text includes
 * `marker` returns, before the transaction's next statement.
 */
export function landingAfterQuery(pool: Pool, marker: string, landing: () => Promise<void>) {
  const state = { landed: false }
  const wrapClient = (client: PoolClient) =>
    new Proxy(client, {
      get(target, property) {
        if (property === 'query') {
          return async (...args: unknown[]) => {
            const result = await (target.query as (...given: unknown[]) => Promise<unknown>)(
              ...args,
            )
            const text =
              typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string })?.text
            if (!state.landed && text?.includes(marker)) {
              state.landed = true
              await landing()
            }
            return result
          }
        }
        const value = Reflect.get(target, property, target) as unknown
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  const wrapped = new Proxy(pool, {
    get(target, property) {
      if (property === 'connect') {
        return async () => wrapClient(await target.connect())
      }
      const value = Reflect.get(target, property, target) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { pool: wrapped, state }
}
