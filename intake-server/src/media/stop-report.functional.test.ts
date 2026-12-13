import assert from 'node:assert/strict'
import { fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  ownerFailureLine,
  ownerFailureMessage,
  stopEventLine,
  stopReport,
  stopSummary,
  type StopReport,
} from '#/media/stop-report.ts'
import { PACKAGE_ROOT } from '#test/support/paths.ts'
import { describe } from 'node:test'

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

    const line = stopEventLine('development_decoder_stopped', stopReport(error))
    assert.equal(line.includes('\n'), false)
    const report = JSON.parse(line) as Record<string, unknown>
    assert.deepEqual(report, {
      event: 'development_decoder_stopped',
      name: 'Error',
      message: 'socket hang up',
      code: 'ECONNRESET',
      stack: 'Error: socket hang up\n    at reserve',
    })
    assert.equal(JSON.stringify(report).includes('secret'), false)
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
    assert.equal(message.failed, true)
    assert.equal(message.errcode, 11)
    assert.equal('path' in message, false)

    const line = ownerFailureLine(message)
    assert.equal(typeof line, 'string')
    assert.equal(line?.includes('\n'), false)
    const report = JSON.parse(line ?? '') as Record<string, unknown>
    assert.equal(report.event, 'local_decoder_owner_failed')
    assert.equal(report.message, 'database disk image is malformed')
    assert.equal(report.errcode, 11)
    assert.equal(JSON.stringify(report).includes('private-owner-file'), false)
  })

  test('an owner message that is not a failure report is not logged', () => {
    assert.equal(ownerFailureLine('ready'), undefined)
    assert.equal(ownerFailureLine('failed'), undefined)
    assert.equal(ownerFailureLine({ failed: true, password: 'secret' }), undefined)
    assert.equal(ownerFailureLine(null), undefined)
  })

  test('a summary names the code and message of the error that stopped the decoder', () => {
    const error = Object.assign(new Error('socket hang up'), {
      code: 'ECONNRESET',
      errcode: 11,
    })
    error.stack = 'Error: socket hang up\n    at reserve (private-frame.ts:1:1)'

    const summary = stopSummary(stopReport(error))
    assert.equal(
      summary,
      'Development decoder stopped: ECONNRESET: socket hang up. Inspect retained commands.',
    )
    assert.equal(summary.includes('private-frame'), false)
  })

  test('a summary names the errcode when the error has no code', () => {
    const error = Object.assign(new Error('database disk image is malformed'), { errcode: 11 })

    assert.equal(
      stopSummary(stopReport(error)),
      'Development decoder stopped: 11: database disk image is malformed. Inspect retained commands.',
    )
  })

  test('a summary names the error name when there is no code or errcode', () => {
    const error = new TypeError('immutable_decoder_required')

    assert.equal(
      stopSummary(stopReport(error)),
      'Development decoder stopped: TypeError: immutable_decoder_required. Inspect retained commands.',
    )
  })

  test('a summary for a thrown non-error gives an unknown reason', () => {
    assert.equal(
      stopSummary(stopReport('decoder_interrupted')),
      'Development decoder stopped for an unknown reason. Inspect retained commands.',
    )
  })

  test('a summary escapes control characters so it stays on one line', () => {
    const error = Object.assign(new Error('first\nsecond\r\u001b[2J third\u0085 fourth\u007f'), {
      code: 'E\tCODE',
    })

    const summary = stopSummary(stopReport(error))
    assert.equal(
      summary,
      'Development decoder stopped: E\\u0009CODE: first\\u000asecond\\u000d\\u001b[2J third\\u0085 fourth\\u007f. Inspect retained commands.',
    )
    assert.doesNotMatch(summary, RAW_CONTROL)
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
    assert.equal(CONTROL_ESCAPES.length, 65)
    for (const [control, escaped] of CONTROL_ESCAPES) {
      const error = Object.assign(new Error(`before${control}after`), { code: `E${control}` })

      assert.equal(
        stopSummary(stopReport(error)),
        `Development decoder stopped: E${escaped}: before${escaped}after. Inspect retained commands.`,
      )
    }
  })

  test('a summary keeps the printable neighbours of the control ranges', () => {
    const error = new Error(' ~\u00a0')

    assert.equal(
      stopSummary(stopReport(error)),
      'Development decoder stopped: Error:  ~\u00a0. Inspect retained commands.',
    )
  })

  test('one report serves both stop lines even when a field changes on a second read', () => {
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
    const line = JSON.parse(stopEventLine('development_decoder_stopped', report)) as Record<
      string,
      unknown
    >
    assert.equal(line.code, 'ECONNRESET')
    assert.equal(
      stopSummary(report),
      'Development decoder stopped: ECONNRESET: socket hang up. Inspect retained commands.',
    )
    assert.equal(reads, 1)
  })

  test('an escaped control character in a name is kept when the name is the label', () => {
    const error = new Error('stopped')
    error.name = 'Bad\u009bName'

    assert.equal(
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

    assert.equal(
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

  /** Standard error must be one JSON event line followed by exactly one summary line. */
  function stopLines(run: DecoderRun) {
    assert.equal(run.code, 1)
    assert.equal(run.stdout, '')
    const lines = run.stderr.split('\n')
    assert.equal(lines.length, 3, run.stderr)
    assert.equal(lines[2], '')
    const report = JSON.parse(lines[0] ?? '') as Record<string, unknown>
    assert.equal(report.event, 'development_decoder_stopped')
    const summary = lines[1] ?? ''
    assert.doesNotMatch(summary, RAW_CONTROL)
    return { report, summary }
  }

  test(
    'the development decoder prints the exception that stopped it',
    { timeout: 20_000 },
    async () => {
      const { report, summary } = stopLines(await runDevelopmentDecoder({}))

      assert.deepEqual(Object.keys(report).sort(), ['code', 'event', 'message', 'name', 'stack'])
      assert.equal(report.name, 'TypeError')
      assert.equal(report.code, 'ERR_INVALID_ARG_TYPE')
      assert.equal(typeof report.message, 'string')
      assert.notEqual(report.message, '')
      assert.match(String(report.stack), STACK_WITH_FRAME)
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

      const { report, summary } = stopLines(await runDevelopmentDecoder({ INTAKE_APP_STATE: root }))

      assert.deepEqual(Object.keys(report).sort(), ['code', 'event', 'message', 'name', 'stack'])
      assert.equal(report.name, 'Error')
      assert.equal(report.code, 'ENOENT')
      assert.equal(report.message, `ENOENT: no such file or directory, realpath '${root}'`)
      assert.match(String(report.stack), STACK_WITH_FRAME)
      const escapedRoot = join(
        tmpdir(),
        'missing-decoder-state\\u000asecond line\\u000d\\u001b[31m\\u0085',
      )
      assert.equal(
        summary,
        `Development decoder stopped: ENOENT: ENOENT: no such file or directory, realpath '${escapedRoot}'. Inspect retained commands.`,
      )
    },
  )

  const EVENT = '{"event":"development_decoder_stopped",'

  /**
   * Each kind of value the preload makes `realpath` reject with, and the exact standard error the
   * real stop handler must write for it. Both lines are written out by hand: JSON escapes C0
   * controls (`\b`, `\n`, `\r`, `\u0001`) and leaves DEL and C1 raw; the summary escapes all three.
   */
  const STOP_OUTPUTS: { fixture: string; event: string; summary: string }[] = [
    {
      fixture: 'code',
      event:
        EVENT +
        '"name":"Error","message":"socket hang up","code":"ECONNRESET",' +
        '"stack":"Error: fixture\\n    at reserve (pool.ts:1:1)"}',
      summary:
        'Development decoder stopped: ECONNRESET: socket hang up. Inspect retained commands.',
    },
    {
      fixture: 'errcode',
      event:
        EVENT +
        '"name":"Error","message":"database disk image is malformed","errcode":11,' +
        '"stack":"Error: fixture\\n    at step (owner.ts:2:2)"}',
      summary:
        'Development decoder stopped: 11: database disk image is malformed. Inspect retained commands.',
    },
    {
      fixture: 'name',
      event:
        EVENT +
        '"name":"TypeError","message":"decoder_state_invalid",' +
        '"stack":"TypeError: fixture\\n    at parse (state.ts:3:3)"}',
      summary:
        'Development decoder stopped: TypeError: decoder_state_invalid. Inspect retained commands.',
    },
    {
      fixture: 'stack',
      event:
        EVENT +
        '"name":"Error","message":"state read failed","code":"E_FIXTURE_STATE",' +
        '"stack":"Error: fixture\\n' +
        '    at readState (fixture-state.ts:10:3)\\n' +
        '    at loadDecoder (fixture-decoder.ts:20:5)\\n' +
        '    at startDecoder (fixture-main.ts:30:7)"}',
      summary:
        'Development decoder stopped: E_FIXTURE_STATE: state read failed. Inspect retained commands.',
    },
    {
      fixture: 'controls',
      event:
        EVENT +
        '"name":"Error","message":"a\\u0001b\\u0007c\\bd\\ne\\rf\\u001bg\u007fh\u0085i\u009bj",' +
        '"stack":"Error: fixture\\n    at read (controls.ts:4:4)"}',
      summary:
        'Development decoder stopped: Error: ' +
        'a\\u0001b\\u0007c\\u0008d\\u000ae\\u000df\\u001bg\\u007fh\\u0085i\\u009bj' +
        '. Inspect retained commands.',
    },
    {
      fixture: 'string',
      event: EVENT + '"name":"unknown","message":"unknown"}',
      summary: 'Development decoder stopped for an unknown reason. Inspect retained commands.',
    },
    {
      fixture: 'malformed',
      event:
        EVENT +
        '"name":"Error","message":42,' +
        '"stack":"Error: fixture\\n    at read (malformed.ts:5:5)"}',
      summary: 'Development decoder stopped: Error: unreadable message. Inspect retained commands.',
    },
  ]

  for (const expected of STOP_OUTPUTS) {
    test(
      `the development decoder's stop handler writes the exact lines for a ${expected.fixture} stop`,
      { timeout: 20_000 },
      async () => {
        const run = await runDevelopmentDecoder({ DECODER_STOP_FIXTURE: expected.fixture }, [
          'decoder-stop-realpath.ts',
        ])

        assert.equal(run.code, 1)
        assert.equal(run.stdout, '')
        assert.equal(run.stderr, `${expected.event}\n${expected.summary}\n`)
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
        const line = ownerFailureLine(message)
        const report = JSON.parse(line ?? '') as Record<string, unknown>
        assert.equal(report.event, 'local_decoder_owner_failed')
        assert.equal(report.message, 'local_owner_configuration_required')
        assert.equal(stderr.includes('local_owner_configuration_required'), false)
      } finally {
        clearTimeout(timer)
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGTERM')
        }
      }
    },
  )

  test('a failure report is clipped to its field bounds', () => {
    const line = ownerFailureLine({
      failed: true,
      name: 'n'.repeat(200),
      message: 'm'.repeat(800),
      code: 'c'.repeat(200),
      stack: 's'.repeat(5_000),
      errcode: 1.5,
    })
    const report = JSON.parse(line ?? '') as Record<string, unknown>
    assert.equal(report.name, 'n'.repeat(80))
    assert.equal(report.message, 'm'.repeat(500))
    assert.equal(report.code, 'c'.repeat(80))
    assert.equal(report.stack, 's'.repeat(4_000))
    assert.equal('errcode' in report, false)
  })
})
