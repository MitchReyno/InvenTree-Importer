import { useSystemClock } from '#test/support/clocks.ts'
import { fork, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test, describe } from 'vitest'
import { fileURLToPath } from 'node:url'
import { errorRecord } from '#/events/error-record.ts'
import { log } from '#/events/log.ts'
import { startLogCapture } from '#test/support/logs.ts'
import { reserveLocalDecoder } from '#/media/local-launcher.ts'
import { ownerFailure } from '#/media/stop-report.ts'
import { PACKAGE_ROOT } from '#test/support/paths.ts'

useSystemClock()

describe('stop-report', () => {
  /** C0, DEL and C1 controls: none may reach the terminal raw in a summary line. */
  const RAW_CONTROL = /[\u0000-\u001f\u007f-\u009f]/

  interface DecoderRun {
    code: unknown
    stdout: string
    stderr: string
  }

  async function runDevelopmentDecoder(
    env: NodeJS.ProcessEnv,
    preload: string[] = [],
  ): Promise<DecoderRun> {
    const preloads = preload.flatMap((fixture) => [
      '--import',
      fileURLToPath(new URL(`../../tests/fixtures/${fixture}`, import.meta.url)),
    ])
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        ...preloads,
        fileURLToPath(new URL('../dev/media-main.ts', import.meta.url)),
      ],
      { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (bytes: Buffer) => {
      stdout += bytes.toString()
    })
    child.stderr.on('data', (bytes: Buffer) => {
      stderr += bytes.toString()
    })
    const timer = setTimeout(() => child.kill('SIGTERM'), 15_000)
    try {
      const [code] = await once(child, 'close')
      return { code, stdout, stderr }
    } finally {
      clearTimeout(timer)
    }
  }

  /** A stack with at least one frame; Node's exact frames are not pinned. */
  const STACK_WITH_FRAME = /\n {4}at \S/

  /** Standard error must be one stop record followed by exactly one summary line. */
  function stopLines(run: DecoderRun) {
    assert.strictEqual(run.code, 1)
    assert.strictEqual(run.stdout, '')
    const lines = run.stderr.split('\n')
    assert.strictEqual(lines.length, 3, run.stderr)
    assert.strictEqual(lines[2], '')
    const record = JSON.parse(lines[0] ?? '') as Record<string, unknown>
    assert.deepEqual(Object.keys(record).sort(), ['error', 'event', 'level', 'role', 'time'])
    assert.strictEqual(record.event, 'development_decoder_stopped')
    assert.strictEqual(record.level, 'error')
    assert.strictEqual(record.role, 'dev-media')
    const error = record.error as Record<string, unknown>
    assert.strictEqual(error.type, 'UnexpectedError')
    assert.strictEqual(error.caught_by, 'development_decoder_stopped')
    const summary = lines[1] ?? ''
    assert.notMatch(summary, RAW_CONTROL)
    return { cause: error.cause as Record<string, unknown>, summary }
  }

  test(
    'the development decoder prints the exception that stopped it',
    { timeout: 20_000 },
    async () => {
      const { cause, summary } = stopLines(await runDevelopmentDecoder({}))

      assert.deepEqual(Object.keys(cause).sort(), ['code', 'message', 'stack', 'type'])
      assert.strictEqual(cause.type, 'TypeError')
      assert.strictEqual(cause.code, 'ERR_INVALID_ARG_TYPE')
      assert.strictEqual(typeof cause.message, 'string')
      assert.notStrictEqual(cause.message, '')
      assert.match(String(cause.stack), STACK_WITH_FRAME)
      assert.match(
        summary,
        /^Development decoder stopped: ERR_INVALID_ARG_TYPE: \S.*\. Inspect retained commands\.$/,
      )
    },
  )

  test(
    'the development decoder summarizes a multiline exception on one line',
    { timeout: 20_000 },
    async () => {
      const root = join(tmpdir(), 'missing-decoder-state\nsecond line\r\u001b[31m\u0085')

      const { cause, summary } = stopLines(await runDevelopmentDecoder({ INTAKE_APP_STATE: root }))

      assert.strictEqual(cause.type, 'Error')
      assert.strictEqual(cause.code, 'ENOENT')
      assert.strictEqual(cause.message, `ENOENT: no such file or directory, realpath '${root}'`)
      assert.match(String(cause.stack), STACK_WITH_FRAME)
      const escapedRoot = join(
        tmpdir(),
        'missing-decoder-state\\u000asecond line\\u000d\\u001b[31m\\u0085',
      )
      assert.strictEqual(
        summary,
        `Development decoder stopped: ENOENT: ENOENT: no such file or directory, realpath '${escapedRoot}'. Inspect retained commands.`,
      )
    },
  )

  test(
    'the local decoder owner sends its exception on the message channel',
    { timeout: 20_000 },
    async () => {
      const child = fork(
        fileURLToPath(new URL('./local-dispatcher-main.ts', import.meta.url)),
        [],
        {
          execArgv: ['--import', 'tsx'],
          cwd: PACKAGE_ROOT,
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
          env: { PATH: process.env.PATH },
        },
      )
      let stderr = ''
      child.stderr?.on('data', (bytes: Buffer) => {
        stderr += bytes.toString()
      })
      const timer = setTimeout(() => child.kill('SIGTERM'), 15_000)
      try {
        const [message] = await once(child, 'message')
        const failure = errorRecord(ownerFailure(message), 'test')
        assert.strictEqual(failure.code, 'local_decoder_owner_failed')
        assert.strictEqual(failure.cause?.message, 'local_owner_configuration_required')
        assert.strictEqual(stderr.includes('local_owner_configuration_required'), false)
      } finally {
        clearTimeout(timer)
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGTERM')
        }
      }
    },
  )

  const SYNTHETIC_KEY = `sk-ant-api03-${'Q7x'.repeat(30)}`
  const IMAGE = `sha256:${'a'.repeat(64)}`

  /** A launcher directory whose stale socket has no listener, so the next reservation elects. */
  async function staleLauncher() {
    const work = await mkdtemp(join(tmpdir(), 'owner-election-'))
    const directory = join(work, 'launcher')
    await mkdir(directory, { mode: 0o700 })
    const socket = join(directory, 'worker.sock')
    const listener = spawnSync(process.execPath, [
      '-e',
      `require('net').createServer().listen(${JSON.stringify(socket)}, () => process.kill(process.pid, 'SIGKILL'))`,
    ])
    assert.strictEqual(listener.signal, 'SIGKILL')
    return { work, directory }
  }

  /** The elector's rejection, written as the stop record that carries it. */
  async function electionFailure(directory: string) {
    const error = await reserveLocalDecoder(IMAGE, 'decode', directory).then(
      () => assert.fail('the election succeeded'),
      (failure: unknown) => failure,
    )
    const capture = startLogCapture({ role: 'dev-media' })
    log.error({ event: 'development_decoder_stopped', error })
    capture.stop()
    return {
      line: capture.lines[0]!,
      record: capture.records[0]!.error as Record<string, unknown>,
    }
  }

  test(
    'an owner failure that quotes a credential across the clip bound reaches the elector redacted',
    { timeout: 30_000 },
    async () => {
      const { work, directory } = await staleLauncher()
      const bin = join(work, 'bin')
      await mkdir(bin)
      // The owner retires the stale owner's decoders first; this docker refuses, quoting the key.
      const owner = createHash('sha256').update(directory).digest('hex')
      const prefix = `Command failed: docker container ls --all --quiet --no-trunc --filter label=bench.intake.decoder-owner=${owner}\n`
      const padding = `${'p'.repeat(495 - prefix.length)} `
      await writeFile(
        join(bin, 'docker'),
        `#!/bin/sh\nprintf '%s' '${padding}${SYNTHETIC_KEY} detail' >&2\nexit 1\n`,
        { mode: 0o755 },
      )
      const path = process.env.PATH
      process.env.PATH = `${bin}:${path}`
      try {
        const { line, record } = await electionFailure(directory)

        assert.strictEqual(record.code, 'local_decoder_owner_failed')
        const cause = record.cause as Record<string, unknown>
        assert.match(String(cause.message), /^Command failed: docker container ls /)
        // The redaction marker replaced the key before the clip, which may cut the marker itself.
        assert.match(String(cause.message), /p \[red/)
        assert.strictEqual(String(cause.message).length, 500)
        assert.strictEqual(line.includes('sk-a'), false, line)
      } finally {
        process.env.PATH = path
        await rm(work, { recursive: true, force: true })
      }
    },
  )

  test(
    'an owner failure keeps the SQLite errcode through the real election',
    { timeout: 30_000 },
    async () => {
      const { work, directory } = await staleLauncher()
      // A directory where the owner's lock database belongs cannot be opened.
      await mkdir(join(directory, 'owner.sqlite'))
      try {
        const { record } = await electionFailure(directory)

        const cause = record.cause as Record<string, unknown>
        assert.strictEqual(cause.message, 'unable to open database file')
        assert.strictEqual(cause.errcode, 14)
        assert.strictEqual(cause.code, 'ERR_SQLITE_ERROR')
      } finally {
        await rm(work, { recursive: true, force: true })
      }
    },
  )
})
