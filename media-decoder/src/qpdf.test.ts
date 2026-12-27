import { afterEach, assert, describe, expect, test, vi } from 'vitest'
import { withQpdf } from './qpdf.ts'

const { execFile, files } = vi.hoisted(() => ({
  execFile: vi.fn(),
  files: {
    mkdtemp: vi.fn(async (prefix: string) => `${prefix}one`),
    readFile: vi.fn(async () => Buffer.from('cut')),
    rm: vi.fn(async () => undefined),
    stat: vi.fn(async () => ({ size: 3 })),
    writeFile: vi.fn(async () => undefined),
  },
}))
vi.mock('node:child_process', () => ({ execFile }))
vi.mock('node:fs/promises', () => files)

type Done = (error: { code?: unknown } | null, stdout: string) => void

/** The program ends with this error and output. The functional test runs a real one. */
function ends(error: { code?: unknown } | null, stdout = '') {
  execFile.mockImplementation((_command, _args, _options, done: Done) => done(error, stdout))
}

describe('qpdf', () => {
  afterEach(() => vi.clearAllMocks())

  test('runs by plain names in a directory of its own, removed afterwards', async () => {
    ends(null, '12\n')

    const read = await withQpdf(
      async (qpdf) => {
        await qpdf.write('source.pdf', 'four')
        assert.deepEqual(await qpdf.run(['--show-npages', 'source.pdf']), {
          code: 0,
          stdout: '12\n',
        })
        assert.strictEqual(await qpdf.size('cut.pdf'), 3)
        return qpdf.read('cut.pdf')
      },
      'qpdf',
      '/scratch',
    )

    assert.strictEqual(read.toString(), 'cut')
    expect(files.writeFile).toHaveBeenCalledWith('/scratch/qpdf-one/source.pdf', 'four')
    expect(execFile.mock.calls[0].slice(0, 3)).toMatchObject([
      'qpdf',
      ['--show-npages', 'source.pdf'],
      { cwd: '/scratch/qpdf-one', killSignal: 'SIGKILL' },
    ])
    expect(files.rm).toHaveBeenCalledWith('/scratch/qpdf-one', { recursive: true, force: true })
  })

  test('gives an exit code, and rejects a program that was stopped, leaving nothing', async () => {
    ends({ code: 3 }, 'warning')
    assert.deepEqual(await withQpdf((qpdf) => qpdf.run([])), { code: 3, stdout: 'warning' })

    // A timeout has no code, and an overlong reply or a missing program has a named one.
    for (const code of [undefined, null, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', 'ENOENT']) {
      ends({ code })
      await expect(withQpdf((qpdf) => qpdf.run([]))).rejects.toThrow('qpdf_interrupted')
    }
    expect(files.rm).toHaveBeenCalledTimes(5)
  })
})
