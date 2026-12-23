import { execFile } from 'node:child_process'
import { chmod, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, assert, beforeEach, describe, expect, test } from 'vitest'
import { loadClientSecret, loadSessionKey, SESSION_KEY_FILE } from './secret-files.ts'

const run = promisify(execFile)
const INTAKE_ROOT = fileURLToPath(new URL('../../', import.meta.url))

/** The key as another server process loads it. */
async function keyInNewProcess(directory: string) {
  const script = `import { loadSessionKey } from '#/access/secret-files.ts'
    process.stdout.write((await loadSessionKey(process.argv[1])).toString('hex'))`
  const { stdout } = await run(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', script, directory],
    { cwd: INTAKE_ROOT },
  )
  return stdout
}

describe('secret files on disk', () => {
  let directory: string
  beforeEach(async () => {
    directory = await realpath(await mkdtemp(join(tmpdir(), 'sign-in-secrets-')))
    await chmod(directory, 0o700)
  })
  afterEach(() => rm(directory, { recursive: true, force: true }))

  test('the key one process makes is the one the next loads, and only its owner can read it', async () => {
    const made = await keyInNewProcess(directory)
    assert.strictEqual((await loadSessionKey(directory)).toString('hex'), made)
    const { mode } = await stat(join(directory, SESSION_KEY_FILE))
    assert.strictEqual(mode & 0o777, 0o600)
  })

  test('a secret other users could read is refused', async () => {
    const file = join(directory, 'sign-in-client-secret')
    await writeFile(file, 'client-secret-1', { mode: 0o600 })
    assert.strictEqual(await loadClientSecret(directory), 'client-secret-1')
    await chmod(file, 0o644)
    await expect(loadClientSecret(directory)).rejects.toMatchObject({
      code: 'secret_file_permissions',
    })
  })
})
