import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { parametersLogged } from '#/agents/raw-output-storage.service.ts'

useSystemClock()

describe('raw-output-storage.raw-output-logging', () => {
  type Session = Parameters<typeof parametersLogged>[0]

  interface Settings {
    limits: { name: string; setting: string; source: string }[]
    explain?: string
    audit?: string
    server?: string
    client?: string
  }

  /** Answers the check's two reads as `pg_settings` and `current_setting(..., true)` would. */
  function session(settings: Settings) {
    return {
      query: async (sql: string) =>
        sql.includes('pg_settings')
          ? { rows: settings.limits }
          : {
              rows: [
                {
                  explain: settings.explain ?? null,
                  audit: settings.audit ?? null,
                  server: settings.server ?? 'UTF8',
                  client: settings.client ?? 'UTF8',
                },
              ],
            },
    } as unknown as Session
  }

  const pinned = (source: string) => [
    { name: 'log_parameter_max_length', setting: '0', source },
    { name: 'log_parameter_max_length_on_error', setting: '0', source },
  ]

  test('limits set for the role, with no logging module loaded, log no bound value', async () => {
    assert.strictEqual(await parametersLogged(session({ limits: pinned('user') })), false)
    assert.strictEqual(await parametersLogged(session({ limits: pinned('database user') })), false)
  })

  test('limits a reload or the client could change are refused, even at 0', async () => {
    assert.strictEqual(
      await parametersLogged(session({ limits: pinned('configuration file') })),
      true,
    )
    assert.strictEqual(await parametersLogged(session({ limits: pinned('client') })), true)
    assert.strictEqual(await parametersLogged(session({ limits: pinned('default') })), true)
  })

  test('a limit above 0, or one missing, is refused', async () => {
    const limits = pinned('user')
    limits[1] = { ...limits[1]!, setting: '64' }
    assert.strictEqual(await parametersLogged(session({ limits })), true)
    assert.strictEqual(
      await parametersLogged(session({ limits: pinned('user').slice(0, 1) })),
      true,
    )
  })

  test('a loaded auto_explain or pgAudit is refused, however it is configured', async () => {
    assert.strictEqual(
      await parametersLogged(session({ limits: pinned('user'), explain: '-1' })),
      true,
    )
    assert.strictEqual(
      await parametersLogged(session({ limits: pinned('user'), audit: 'none' })),
      true,
    )
  })

  test('a database or connection not in UTF-8 is refused, as a failed conversion quotes the bytes', async () => {
    assert.strictEqual(
      await parametersLogged(session({ limits: pinned('user'), server: 'LATIN1' })),
      true,
    )
    assert.strictEqual(
      await parametersLogged(session({ limits: pinned('user'), client: 'SQL_ASCII' })),
      true,
    )
  })
})
