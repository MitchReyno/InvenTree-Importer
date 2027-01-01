import { assert, describe, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { operationalDatabase, PACKAGED_DATABASE } from './config.ts'

const COMPOSE = new URL('../../../tooling/deployment/host.compose.yaml', import.meta.url)

describe('config', () => {
  test('operations accept the database the packaged deployment creates and connects to', () => {
    const compose = readFileSync(COMPOSE, 'utf8')
    const named = [
      /^ +POSTGRES_DB: (\S+)$/m,
      /^ +test: \[CMD, pg_isready, .*-d, (\S+)\]$/m,
      /^ +INTAKE_DATABASE_URL: postgresql:\/\/[^/]+\/(\S+)$/m,
    ].map((setting) => setting.exec(compose)?.[1])

    assert.deepEqual(named, [PACKAGED_DATABASE, PACKAGED_DATABASE, PACKAGED_DATABASE])
    assert.strictEqual(
      operationalDatabase(`postgresql://postgres:p@127.0.0.1/${named[0]}`).name,
      PACKAGED_DATABASE,
    )
  })
})
