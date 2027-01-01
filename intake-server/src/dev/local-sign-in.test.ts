import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, beforeEach, describe, expect, test, vi } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { useSystemClock } from '#test/support/clocks.ts'
import { provideLocalSignIn } from './local-sign-in.ts'

// The real store runs a program to check access lists; its own tests cover that.
const files = vi.hoisted(() => ({ kept: new Map<string, string>(), writes: 0 }))
vi.mock('#/inventory/credential-store.ts', () => ({
  readOwnerOnlyFile: async (directory: string, name: string) => {
    const text = files.kept.get(join(directory, name))
    return text === undefined ? undefined : { text }
  },
  writeOwnerOnlyFile: async (directory: string, name: string, text: string) => {
    files.writes += 1
    files.kept.set(join(directory, name), text)
  },
}))

useSystemClock()

describe('signing in with the local InvenTree', () => {
  beforeEach(() => {
    files.kept.clear()
    files.writes = 0
  })

  function stack(onEnd: (run: () => void) => void) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'local-sign-in-')))
    onEnd(() => rmSync(root, { recursive: true }))
    const state = join(root, 'state')
    mkdirSync(state, { mode: 0o700 })
    const secrets = join(root, 'secrets')
    return {
      register: (client: object | undefined) =>
        writeFileSync(join(state, 'inventree-dev.json'), JSON.stringify({ sign_in: client }), {
          mode: 0o600,
        }),
      provide: () => provideLocalSignIn({ INTAKE_DEV_STATE: state }, secrets),
      secret: () => files.kept.get(join(secrets, 'sign-in-client-secret')),
    }
  }
  const client = (digit: string) => ({
    client_id: digit.repeat(40),
    client_secret: digit.repeat(64),
  })

  test('the app gets the registered client, and a new one after a reset', async (t) => {
    const local = stack(testCleanup(t).after)
    for (const digit of ['1', '1', '2']) {
      local.register(client(digit))
      assert.strictEqual(await local.provide(), digit.repeat(40))
      assert.strictEqual(local.secret(), digit.repeat(64))
    }
    // The unchanged client wasn't written again.
    assert.strictEqual(files.writes, 2)
  })

  test('a stack with no usable client is refused', async (t) => {
    const local = stack(testCleanup(t).after)
    await expect(local.provide()).rejects.toThrow('local_inventree_not_ready_run_up')
    for (const broken of [undefined, { ...client('1'), client_secret: 'short' }]) {
      local.register(broken)
      await expect(local.provide()).rejects.toThrow('local_inventree_not_ready_run_up')
    }
  })
})
