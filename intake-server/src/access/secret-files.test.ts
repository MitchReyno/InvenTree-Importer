import { afterEach, assert, describe, expect, test, vi } from 'vitest'
import { loadClientSecret, loadSessionKey, SESSION_KEY_FILE } from './secret-files.ts'

// Reading a real store asks macOS for access lists through `ls`, which a unit test may not start;
// `secret-files.functional.test.ts` uses real files.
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

describe('secret files', () => {
  afterEach(() => files.clear())

  test('a client secret is read without its trailing newline, and an empty file is none', async () => {
    assert.isUndefined(await loadClientSecret('/secrets'))
    files.set('sign-in-client-secret', '  \n')
    assert.isUndefined(await loadClientSecret('/secrets'))
    files.set('sign-in-client-secret', 'client-secret-1\n')
    assert.strictEqual(await loadClientSecret('/secrets'), 'client-secret-1')
  })

  test('the session key is made once and then kept', async () => {
    const key = await loadSessionKey('/secrets')
    assert.strictEqual(key.length, 32)
    assert.isTrue((await loadSessionKey('/secrets')).equals(key))
  })

  test('a damaged key is refused, not replaced', async () => {
    files.set(SESSION_KEY_FILE, 'abc')
    await expect(loadSessionKey('/secrets')).rejects.toMatchObject({ code: 'secret_file_invalid' })
    assert.strictEqual(files.get(SESSION_KEY_FILE), 'abc')
  })
})
