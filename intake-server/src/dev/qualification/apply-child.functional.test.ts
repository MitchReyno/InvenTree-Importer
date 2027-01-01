import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, onTestFinished, test } from 'vitest'
import { applyChild, processes } from './apply-child.ts'

describe('apply-child', () => {
  test('this process’s own apply child is found among every process, and stopped', async () => {
    const root = await mkdtemp(join(tmpdir(), 'apply-child-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const folder = join(root, 'src/execution')
    await mkdir(folder, { recursive: true })
    const program = join(folder, 'worker-main.ts')
    await writeFile(program, `process.stdout.write('up'); setInterval(() => undefined, 1000)`)
    const child = spawn(process.execPath, [program], { stdio: ['ignore', 'pipe', 'inherit'] })
    onTestFinished(() => void child.kill('SIGKILL'))
    const exited = once(child, 'exit')
    await once(child.stdout, 'data')

    const found = applyChild(await processes.list(), process.pid)
    assert.strictEqual(found, child.pid)
    processes.kill(found!)
    assert.deepEqual(await exited, [null, 'SIGKILL'])
  })
})
