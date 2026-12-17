import { useSystemClock } from '#test/support/clocks.ts'
import { fork, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { fileURLToPath } from 'node:url'
import { errorRecord } from '#/events/error-record.ts'
import { log } from '#/events/log.ts'
import { startLogCapture } from '#test/support/logs.ts'
import { reserveLocalDecoder } from '#/media/local-launcher.ts'
import {
  ownerFailure,
  ownerFailureMessage,
  stopReport,
  stopSummary,
  type StopReport,
} from '#/media/stop-report.ts'
import { PACKAGE_ROOT } from '#test/support/paths.ts'

useSystemClock()

describe('stop-report', () => {
  /** C0, DEL and C1 controls: none may reach the terminal raw in a summary line. */
  const RAW_CONTROL = /[\u0000-\u001f\u007f-\u009f]/

  test('a stopped decoder reports its name, message, code and stack, and nothing else', () => {
    const error = Object.assign(new Error('socket hang up'), {
      code: 'ECONNRESET',
      connection: 'postgres://app:secret@127.0.0.1/intake',
      password: 'secret',
    })
    error.stack = 'Error: socket hang up\n    at reserve'

    const report = stopReport(error)
    assert.deepEqual(report, {
      name: 'Error',
      message: 'socket hang up',
      code: 'ECONNRESET',
      stack: 'Error: socket hang up\n    at reserve',
    })
    assert.strictEqual(JSON.stringify(report).includes('secret'), false)
  })

  test('a non-error stop has a fixed unknown report', () => {
    assert.deepEqual(stopReport('decoder_interrupted'), { name: 'unknown', message: 'unknown' })
  })

  test('an owner failure keeps the sqlite errcode and drops every other field', () => {
    const error = Object.assign(new Error('database disk image is malformed'), {
      errcode: 11,
      path: 'private-owner-file',
    })
    const message = ownerFailureMessage(error)
    assert.strictEqual(message.failed, true)
    assert.strictEqual(message.errcode, 11)
    assert.strictEqual('path' in message, false)

    const failure = errorRecord(ownerFailure(message), 'test')
    assert.strictEqual(failure.code, 'local_decoder_owner_failed')
    assert.strictEqual(failure.cause?.message, 'database disk image is malformed')
    assert.strictEqual(failure.cause?.errcode, 11)
    assert.strictEqual(JSON.stringify(failure).includes('private-owner-file'), false)
  })

  test('an owner message that is not a failure report is not logged', () => {
    assert.strictEqual(ownerFailure('ready'), undefined)
    assert.strictEqual(ownerFailure('failed'), undefined)
    assert.strictEqual(ownerFailure({ failed: true, password: 'secret' }), undefined)
    assert.strictEqual(ownerFailure(null), undefined)
  })

  test('a summary names the code and message of the error that stopped the decoder', () => {
    const error = Object.assign(new Error('socket hang up'), {
      code: 'ECONNRESET',
      errcode: 11,
    })
    error.stack = 'Error: socket hang up\n    at reserve (private-frame.ts:1:1)'

    const summary = stopSummary(stopReport(error))
    assert.strictEqual(
      summary,
      'Development decoder stopped: ECONNRESET: socket hang up. Inspect retained commands.',
    )
    assert.strictEqual(summary.includes('private-frame'), false)
  })

  test('a summary names the errcode when the error has no code', () => {
    const error = Object.assign(new Error('database disk image is malformed'), { errcode: 11 })

    assert.strictEqual(
      stopSummary(stopReport(error)),
      'Development decoder stopped: 11: database disk image is malformed. Inspect retained commands.',
    )
  })

  test('a summary names the error name when there is no code or errcode', () => {
    const error = new TypeError('immutable_decoder_required')

    assert.strictEqual(
      stopSummary(stopReport(error)),
      'Development decoder stopped: TypeError: immutable_decoder_required. Inspect retained commands.',
    )
  })

  test('a summary for a thrown non-error gives an unknown reason', () => {
    assert.strictEqual(
      stopSummary(stopReport('decoder_interrupted')),
      'Development decoder stopped for an unknown reason. Inspect retained commands.',
    )
  })

  test('a summary escapes control characters so it stays on one line', () => {
    const error = Object.assign(new Error('first\nsecond\r\u001b[2J third\u0085 fourth\u007f'), {
      code: 'E\tCODE',
    })

    const summary = stopSummary(stopReport(error))
    assert.strictEqual(
      summary,
      'Development decoder stopped: E\\u0009CODE: first\\u000asecond\\u000d\\u001b[2J third\\u0085 fourth\\u007f. Inspect retained commands.',
    )
    assert.notMatch(summary, RAW_CONTROL)
  })

  /** Every C0 control, DEL and every C1 control, each with its escaped form written out. */
  const CONTROL_ESCAPES: [string, string][] = [
    ['\u0000', '\\u0000'],
    ['\u0001', '\\u0001'],
    ['\u0002', '\\u0002'],
    ['\u0003', '\\u0003'],
    ['\u0004', '\\u0004'],
    ['\u0005', '\\u0005'],
    ['\u0006', '\\u0006'],
    ['\u0007', '\\u0007'],
    ['\u0008', '\\u0008'],
    ['\u0009', '\\u0009'],
    ['\u000a', '\\u000a'],
    ['\u000b', '\\u000b'],
    ['\u000c', '\\u000c'],
    ['\u000d', '\\u000d'],
    ['\u000e', '\\u000e'],
    ['\u000f', '\\u000f'],
    ['\u0010', '\\u0010'],
    ['\u0011', '\\u0011'],
    ['\u0012', '\\u0012'],
    ['\u0013', '\\u0013'],
    ['\u0014', '\\u0014'],
    ['\u0015', '\\u0015'],
    ['\u0016', '\\u0016'],
    ['\u0017', '\\u0017'],
    ['\u0018', '\\u0018'],
    ['\u0019', '\\u0019'],
    ['\u001a', '\\u001a'],
    ['\u001b', '\\u001b'],
    ['\u001c', '\\u001c'],
    ['\u001d', '\\u001d'],
    ['\u001e', '\\u001e'],
    ['\u001f', '\\u001f'],
    ['\u007f', '\\u007f'],
    ['\u0080', '\\u0080'],
    ['\u0081', '\\u0081'],
    ['\u0082', '\\u0082'],
    ['\u0083', '\\u0083'],
    ['\u0084', '\\u0084'],
    ['\u0085', '\\u0085'],
    ['\u0086', '\\u0086'],
    ['\u0087', '\\u0087'],
    ['\u0088', '\\u0088'],
    ['\u0089', '\\u0089'],
    ['\u008a', '\\u008a'],
    ['\u008b', '\\u008b'],
    ['\u008c', '\\u008c'],
    ['\u008d', '\\u008d'],
    ['\u008e', '\\u008e'],
    ['\u008f', '\\u008f'],
    ['\u0090', '\\u0090'],
    ['\u0091', '\\u0091'],
    ['\u0092', '\\u0092'],
    ['\u0093', '\\u0093'],
    ['\u0094', '\\u0094'],
    ['\u0095', '\\u0095'],
    ['\u0096', '\\u0096'],
    ['\u0097', '\\u0097'],
    ['\u0098', '\\u0098'],
    ['\u0099', '\\u0099'],
    ['\u009a', '\\u009a'],
    ['\u009b', '\\u009b'],
    ['\u009c', '\\u009c'],
    ['\u009d', '\\u009d'],
    ['\u009e', '\\u009e'],
    ['\u009f', '\\u009f'],
  ]

  test('a summary escapes every C0, DEL and C1 control character', () => {
    assert.strictEqual(CONTROL_ESCAPES.length, 65)
    for (const [control, escaped] of CONTROL_ESCAPES) {
      const error = Object.assign(new Error(`before${control}after`), { code: `E${control}` })

      assert.strictEqual(
        stopSummary(stopReport(error)),
        `Development decoder stopped: E${escaped}: before${escaped}after. Inspect retained commands.`,
      )
    }
  })

  test('a summary keeps the printable neighbours of the control ranges', () => {
    const error = new Error(' ~\u00a0')

    assert.strictEqual(
      stopSummary(stopReport(error)),
      'Development decoder stopped: Error:  ~\u00a0. Inspect retained commands.',
    )
  })

  test('the summary reads each field of the error once', () => {
    let reads = 0
    const error = new Error('socket hang up')
    Object.defineProperty(error, 'code', {
      get() {
        reads += 1
        if (reads > 1) {
          throw new Error('code read twice')
        }
        return 'ECONNRESET'
      },
    })

    const report = stopReport(error)
    assert.strictEqual(report.code, 'ECONNRESET')
    assert.strictEqual(
      stopSummary(report),
      'Development decoder stopped: ECONNRESET: socket hang up. Inspect retained commands.',
    )
    assert.strictEqual(reads, 1)
  })

  test('an escaped control character in a name is kept when the name is the label', () => {
    const error = new Error('stopped')
    error.name = 'Bad\u009bName'

    assert.strictEqual(
      stopSummary(stopReport(error)),
      'Development decoder stopped: Bad\\u009bName: stopped. Inspect retained commands.',
    )
  })

  test('a summary falls back for fields that are not strings at runtime', () => {
    const report = {
      name: 404,
      message: { text: 'not a string' },
      code: 7,
      errcode: 1.5,
    } as unknown as StopReport

    assert.strictEqual(
      stopSummary(report),
      'Development decoder stopped: unreadable error name: unreadable message. Inspect retained commands.',
    )
  })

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

  /**
   * Each kind of value the preload makes `realpath` reject with, the cause the stop record must
   * hold for it, and the exact summary line. The summary escapes C0, DEL and C1 controls.
   */
  const STOP_OUTPUTS: { fixture: string; cause: Record<string, unknown>; summary: string }[] = [
    {
      fixture: 'code',
      cause: {
        type: 'Error',
        message: 'socket hang up',
        code: 'ECONNRESET',
        stack: 'Error: fixture\n    at reserve (pool.ts:1:1)',
      },
      summary:
        'Development decoder stopped: ECONNRESET: socket hang up. Inspect retained commands.',
    },
    {
      fixture: 'errcode',
      cause: {
        type: 'Error',
        message: 'database disk image is malformed',
        errcode: 11,
        stack: 'Error: fixture\n    at step (owner.ts:2:2)',
      },
      summary:
        'Development decoder stopped: 11: database disk image is malformed. Inspect retained commands.',
    },
    {
      fixture: 'name',
      cause: {
        type: 'TypeError',
        message: 'decoder_state_invalid',
        stack: 'TypeError: fixture\n    at parse (state.ts:3:3)',
      },
      summary:
        'Development decoder stopped: TypeError: decoder_state_invalid. Inspect retained commands.',
    },
    {
      fixture: 'stack',
      cause: {
        type: 'Error',
        message: 'state read failed',
        code: 'E_FIXTURE_STATE',
        stack:
          'Error: fixture\n' +
          '    at readState (fixture-state.ts:10:3)\n' +
          '    at loadDecoder (fixture-decoder.ts:20:5)\n' +
          '    at startDecoder (fixture-main.ts:30:7)',
      },
      summary:
        'Development decoder stopped: E_FIXTURE_STATE: state read failed. Inspect retained commands.',
    },
    {
      fixture: 'controls',
      cause: {
        type: 'Error',
        message: 'a\u0001b\u0007c\bd\ne\rf\u001bg\u007fh\u0085i\u009bj',
        stack: 'Error: fixture\n    at read (controls.ts:4:4)',
      },
      summary:
        'Development decoder stopped: Error: ' +
        'a\\u0001b\\u0007c\\u0008d\\u000ae\\u000df\\u001bg\\u007fh\\u0085i\\u009bj' +
        '. Inspect retained commands.',
    },
    {
      fixture: 'string',
      cause: { type: 'non_error', message: 'decoder_interrupted' },
      summary: 'Development decoder stopped for an unknown reason. Inspect retained commands.',
    },
    {
      fixture: 'malformed',
      cause: { type: 'Error', code: '7', stack: 'Error: fixture\n    at read (malformed.ts:5:5)' },
      summary: 'Development decoder stopped: Error: unreadable message. Inspect retained commands.',
    },
  ]

  for (const expected of STOP_OUTPUTS) {
    test(
      `the development decoder's stop handler writes the record and summary for a ${expected.fixture} stop`,
      { timeout: 20_000 },
      async () => {
        const run = await runDevelopmentDecoder({ DECODER_STOP_FIXTURE: expected.fixture }, [
          'decoder-stop-realpath.ts',
        ])

        const { cause, summary } = stopLines(run)
        assert.deepEqual(cause, expected.cause)
        assert.strictEqual(summary, expected.summary)
      },
    )
  }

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

  test('a failure report is clipped to its field bounds', () => {
    const failure = ownerFailure({
      failed: true,
      name: 'n'.repeat(200),
      message: 'm'.repeat(800),
      code: 'c'.repeat(200),
      stack: 's'.repeat(5_000),
      errcode: 1.5,
    })
    const report = errorRecord(failure, 'test').cause as unknown as Record<string, unknown>
    assert.strictEqual(report.name, 'n'.repeat(80))
    assert.strictEqual(report.message, 'm'.repeat(500))
    assert.strictEqual(report.code, 'c'.repeat(80))
    assert.strictEqual(report.stack, 's'.repeat(4_000))
    assert.strictEqual('errcode' in report, false)
  })

  /** A credential the redactor knows by its shape, long enough to straddle a clip boundary. */
  const SYNTHETIC_KEY = `sk-ant-api03-${'Q7x'.repeat(30)}`

  test('an owner report is redacted before it is clipped, so no part of a credential is left', () => {
    // The key starts four characters before the message bound, so a clip first would keep `sk-a`.
    const message = `${'m'.repeat(495)} ${SYNTHETIC_KEY} after`
    const report = ownerFailureMessage(new Error(message))

    assert.strictEqual(report.message.length <= 500, true)
    assert.strictEqual(report.message.startsWith(`${'m'.repeat(495)} `), true)
    assert.strictEqual(report.message.includes('sk-a'), false, report.message)
  })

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

  test('a stop on an error whose message is null or undefined still yields a report and summary', () => {
    for (const message of [null, undefined]) {
      const error = new Error('placeholder')
      Object.defineProperty(error, 'message', { value: message })
      const report = stopReport(error)

      assert.strictEqual(report.message, 'unreadable message')
      assert.strictEqual(
        stopSummary(report),
        'Development decoder stopped: Error: unreadable message. Inspect retained commands.',
      )
      // The owner sends the same report, and the elector accepts it as a cause.
      const failure = errorRecord(ownerFailure(ownerFailureMessage(error)), 'test')
      assert.strictEqual(failure.cause?.message, 'unreadable message')
    }
  })
})
