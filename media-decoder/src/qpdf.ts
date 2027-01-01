import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Ends before the container's own 25 s limit, which can't say what went wrong. */
const QPDF_MILLISECONDS = 15_000
/** Enough for 30 page dictionaries; a larger reply is not an ordinary document's. */
const QPDF_REPLY_BYTES = 8 * 1024 * 1024

/** A private directory of files by plain name, and `qpdf` run in it. */
export interface QpdfWorkspace {
  write(name: string, content: Buffer | string): Promise<void>
  read(name: string): Promise<Buffer>
  size(name: string): Promise<number>
  /** Rejects with `qpdf_interrupted` when the program didn't finish by itself. */
  run(args: readonly string[]): Promise<{ code: number; stdout: string }>
}

/** Gives `use` a new workspace and removes it afterwards, whatever happened. */
export async function withQpdf<T>(
  use: (workspace: QpdfWorkspace) => Promise<T>,
  command = 'qpdf',
  scratch = tmpdir(),
): Promise<T> {
  const directory = await mkdtemp(join(scratch, 'qpdf-'))
  try {
    return await use({
      write: (name, content) => writeFile(join(directory, name), content),
      read: (name) => readFile(join(directory, name)),
      size: async (name) => (await stat(join(directory, name))).size,
      run: (args) => run(command, args, directory),
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function run(command: string, args: readonly string[], cwd: string) {
  const options = {
    cwd,
    timeout: QPDF_MILLISECONDS,
    maxBuffer: QPDF_REPLY_BYTES,
    killSignal: 'SIGKILL' as const,
  }
  return new Promise<{ code: number; stdout: string }>((resolve, reject) => {
    execFile(command, args, options, (error, stdout) => {
      const code = error ? error.code : 0
      if (typeof code === 'number') {
        resolve({ code, stdout })
      } else {
        reject(new Error('qpdf_interrupted', { cause: error }))
      }
    })
  })
}
