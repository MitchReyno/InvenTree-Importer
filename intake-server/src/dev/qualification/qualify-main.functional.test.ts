import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, describe, onTestFinished, test } from 'vitest'

describe('qualify-main', () => {
  async function run(env: Record<string, string>) {
    const program = fileURLToPath(new URL('./qualify-main.ts', import.meta.url))
    const child = spawn(process.execPath, ['--import', 'tsx', program], {
      env: { PATH: process.env.PATH, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (bytes: Buffer) => {
        output += bytes.toString()
      })
    }
    const [code] = (await once(child, 'close')) as [number | null]
    return { code, output }
  }

  test('without a running app that writes to the local stack it stops and says so', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'qualify-main-')))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    assert.deepEqual(await run({ INTAKE_APP_STATE: root, INTAKE_DEV_STATE: root }), {
      code: 1,
      output: 'The qualification stopped: qualification_needs_a_running_writable_app\n',
    })
    assert.deepEqual(await run({}), {
      code: 1,
      output: 'The qualification stopped: run_pnpm_dev_qualify\n',
    })
  })
})
