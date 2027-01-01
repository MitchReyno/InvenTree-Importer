import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { createLogin, grantLogin, type LoginPurpose } from './logins.ts'

/** A server that knows every relation, and keeps the privileges it is told to give. */
function server() {
  const grants: string[] = []
  const { pool, queries } = fakePool([
    {
      match: /^GRANT /,
      reply: (_values, text) => {
        grants.push(text.replaceAll(/\s+/g, ' '))
        return []
      },
    },
    { match: 'to_regclass', reply: ([relation]) => [{ relation, present: true }] },
    { match: 'current_database()', reply: () => [{ name: 'intake_dev_one' }] },
    { match: 'pg_class', reply: () => [{ name: 'fake_part', kind: 'r' }] },
    { match: '', reply: () => [] },
  ])
  return { pool, queries, grants }
}

describe('logins', () => {
  test('each process is given what only it needs, and under its own role', async () => {
    const own: Record<LoginPurpose, RegExp> = {
      api: /INSERT.* ON .*manual_approval/,
      processing: /INSERT.* ON .*processing_attempt/,
      media: /UPDATE\(revision\) ON media_batch/,
      runner: /SELECT.* ON .*manual_dispatch/,
      apply: /INSERT.* ON .*executor_/,
      scheduler: /CREATE ON DATABASE "intake_dev_one"/,
      fake: /INSERT.* ON fake_part/,
    }
    for (const [purpose, expected] of Object.entries(own)) {
      const { pool, grants } = server()
      await grantLogin(pool, 'intake_login', purpose as LoginPurpose)

      assert.isTrue(
        grants.some((grant) => expected.test(grant)),
        purpose,
      )
      assert.isTrue(
        grants.every((grant) => /\bTO "?intake_login"?/.test(grant)),
        purpose,
      )
    }
  })

  test('a login is a restricted role named in its own URL', async () => {
    const { pool, queries } = server()

    const { name, url } = await createLogin(
      pool,
      'postgresql://postgres:admin@127.0.0.1:55433/intake_dev_one',
      6,
    )

    assert.match(name, /^intake_[a-f0-9]{32}$/)
    const login = new URL(url)
    assert.deepEqual(
      [login.username, login.host, login.pathname],
      [name, '127.0.0.1:55433', '/intake_dev_one'],
    )
    assert.notInclude(url, 'admin')
    assert.include(
      queries[0]!.text,
      `CREATE ROLE ${name} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 6;`,
    )
    assert.include(queries[0]!.text, login.password)
  })
})
