import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, describe, test } from 'vitest'
import { withQpdf } from './qpdf.ts'

/** Node stands in for `qpdf`: only the decoder image has the real program. */
describe('qpdf workspace', () => {
  let scratch: string

  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), 'qpdf-test-'))
  })

  afterEach(async () => {
    await rm(scratch, { recursive: true, force: true })
  })

  const inNode = <T>(use: Parameters<typeof withQpdf<T>>[0]) =>
    withQpdf(use, process.execPath, scratch)

  test('runs in its own directory of files', async () => {
    await inNode(async (qpdf) => {
      await qpdf.write('source.pdf', 'four')
      const copy = 'const fs=require("fs");fs.copyFileSync("source.pdf","cut.pdf");console.log(7)'
      assert.deepEqual(await qpdf.run(['-e', copy]), { code: 0, stdout: '7\n' })
      assert.strictEqual((await qpdf.read('cut.pdf')).toString(), 'four')
      assert.strictEqual(await qpdf.size('cut.pdf'), 4)
    })
  })

  test('reports an exit code, and rejects a program that did not finish', async () => {
    await inNode(async (qpdf) => {
      assert.strictEqual((await qpdf.run(['-e', 'process.exit(3)'])).code, 3)
      await assertInterrupted(qpdf.run(['-e', 'process.kill(process.pid,"SIGKILL")']))
      await assertInterrupted(qpdf.run(['-e', 'console.log("x".repeat(9*1024*1024))']))
    })
    await assertInterrupted(withQpdf((qpdf) => qpdf.run([]), 'no-such-program', scratch))
  })

  test('removes the directory, also after a failure', async () => {
    await inNode((qpdf) => qpdf.write('source.pdf', 'four'))
    await assertInterrupted(
      inNode(async () => {
        throw new Error('qpdf_interrupted')
      }),
    )
    assert.deepEqual(await readdir(scratch), [])
  })
})

async function assertInterrupted(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  )
  assert.strictEqual((error as Error | undefined)?.message, 'qpdf_interrupted')
}
