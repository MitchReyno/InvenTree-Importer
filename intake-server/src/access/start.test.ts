import type { Pool } from 'pg'
import { afterEach, assert, describe, expect, test, vi } from 'vitest'
import { devConfig } from '#/config.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { CLIENT_SECRET_FILE } from './secret-files.ts'
import { accessSettings } from './settings.ts'
import { signInMode } from './start.ts'

// Real files need a process to read their access lists; `start.functional.test.ts` uses them.
const files = vi.hoisted(() => new Map<string, string>())
vi.mock('#/inventory/credential-store.ts', async (original) => ({
  ...(await original<object>()),
  readOwnerOnlyFile: async (_directory: string, name: string) => {
    const text = files.get(name)
    return text === undefined ? null : { text, savedAt: '' }
  },
  writeOwnerOnlyFile: async (_directory: string, name: string, content: string) => {
    files.set(name, content)
  },
}))

useSystemClock()

describe('starting sign-in mode', () => {
  afterEach(() => files.clear())

  const secretsDir = '/secrets'
  // Building the mode asks the database nothing.
  const pool = {} as Pool
  const complete = () => ({
    INTAKE_ACCESS_MODE: 'inventree-login',
    INTAKE_SIGN_IN_ISSUER: 'https://inventree.example/o',
    INTAKE_SIGN_IN_CLIENT_ID: 'bench-intake',
    INTAKE_OWNER_USER_ID: '7',
    INTAKE_READ_ORIGIN: 'https://inventree.example',
    INTAKE_DATABASE_URL: 'postgres://127.0.0.1/test',
    INTAKE_DEV_API_KEY: 'fake-test-key-only',
    INTAKE_CREDENTIAL_REF: 'fixture-v1',
    INTAKE_SECRETS_DIR: secretsDir,
  })
  const start = (env: Record<string, string>) => {
    const config = devConfig(env)
    const resources = { pool, secretsDir, deploymentId: undefined }
    return signInMode(accessSettings(env, config), config, resources)
  }
  const addClientSecret = () => files.set(CLIENT_SECRET_FILE, 'client-secret-for-this-test\n')

  test('development-key mode has no sign-in', async () => {
    assert.isUndefined(await start({ ...complete(), INTAKE_ACCESS_MODE: 'development-key' }))
  })

  test('complete settings and a client secret are ready', async () => {
    addClientSecret()
    assert.isTrue((await start(complete()))?.ready)
  })

  test('anything missing leaves a gate that lets nobody in, and is named in the log', async (t) => {
    const logs = captureLogs(t)
    const noSecret = await start(complete())
    addClientSecret()
    const { INTAKE_OWNER_USER_ID: _owner, ...noOwner } = complete()
    const noOwnerId = await start(noOwner)
    for (const mode of [noSecret, noOwnerId]) {
      assert(mode)
      assert.isFalse(mode.ready)
      const access = await mode.gate.access({ headers: {} } as never)
      assert.strictEqual(access.status, 'setup_required')
    }
    const setup = logs.records.filter(({ event }) => event === 'sign_in_setup_required')
    expect(setup).toMatchObject([
      { missing: [CLIENT_SECRET_FILE] },
      { missing: ['INTAKE_OWNER_USER_ID'] },
    ])
  })
})
