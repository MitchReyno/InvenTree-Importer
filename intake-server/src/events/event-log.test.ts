import { useSystemClock } from '#test/support/clocks.ts'
import { startLogCapture } from '#test/support/logs.ts'
import { assert } from '@invimport/test-kit/assert'
import { afterEach, describe, test, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IntakeError } from '#/errors/intake-error.ts'
import {
  configureLog,
  InvalidLogLevel,
  MAX_IDENTITY_CHARS,
  MAX_RECORD_BYTES,
  outputStream,
  parseLogLevel,
  log,
  withLogContext,
  type Level,
  swapLogStream,
  type LogRecord,
} from './log.ts'
import { errorRecord, type ErrorRecord } from './error-record.ts'
import { failureRun, keyedFailureRun } from './failure-run.ts'
import { generator } from '#test/support/continuation.ts'
import { LogRedactor } from '#/redaction/log-redaction.ts'
import { ProjectionAborted } from '#/live/projection-gate.service.ts'
import { CaptureError } from '#/capture/model.ts'
import { ProcessingError } from '#/processing/model.ts'
import { CommandPayloadConflict } from '#/db/authority.ts'
import { BlobCorruptError } from '#/media/blobs/blob-store.service.ts'
import { SecretStoreError } from '#/inventory/credential-store.ts'
import { TokenEchoError, InventoryTransportError } from '#/inventory/transport.ts'
import { BoundedBodyError } from '#/capture/bounded-body.ts'
import { PartSpecError } from '#/capture/part-spec.ts'
import { ResearchError } from '#/research/errors.ts'
import { DesignationRefusal } from '#/operations/designate.service.ts'
import { CutoverBlockedError } from '#/execution/cutover.service.ts'
import { IdentityReadError } from '#/execution/server-identity.ts'
import { TransferRefusal } from '#/execution/attachments/part-attachment-index.service.ts'
import { DecoderDispatcherBusyError } from '#/media/dispatcher-client.ts'
import { TurnAttemptNotRunning } from '#/agents/session/slots.service.ts'
import { SessionCapacityUnavailable } from '#/agents/session/session-adapters.ts'
import { SupervisorLockLostError } from '#/agents/supervisor-fence.service.ts'
import { VersionLimitError } from '#/agents/shared-vm/credentials/credential-versions.ts'
import { CatalogReadError } from '#/agents/model-catalog/normalise.ts'
import { WalkRefused } from '#/agents/raw-output-frames.ts'
import { RawOutputUnavailable } from '#/agents/raw-output-storage.service.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'

useSystemClock()

describe('event-log', () => {
  class TestFailure extends IntakeError {
    readonly code = 'test_failure'
  }

  function single(captured: { records: LogRecord[] }) {
    assert.strictEqual(captured.records.length, 1)
    return captured.records[0]!
  }

  /** A temporary directory removed when the test ends. */
  function temporaryDirectory(t: TestContext) {
    const directory = mkdtempSync(join(tmpdir(), 'event-log-'))
    testCleanup(t).after(() => rmSync(directory, { recursive: true, force: true }))
    return directory
  }

  /** Points the process's logger at `fd`, as role `web`, until the test ends. */
  function processLogOn(t: TestContext, fd: number, level: Level) {
    const restoreStream = swapLogStream(outputStream(fd, new LogRedactor()))
    const earlier = configureLog({ role: 'web', level })
    testCleanup(t).after(() => {
      configureLog(earlier)
      restoreStream()
    })
  }

  let capture: ReturnType<typeof startLogCapture> | undefined
  afterEach(() => capture?.stop())

  /** Captures what the process's logger writes from here; an earlier capture of the test stops. */
  function recording(options: { level?: Level } = {}) {
    capture?.stop()
    capture = startLogCapture(options)
    return capture
  }

  function fileLog(t: TestContext, level: Level = 'info') {
    const directory = mkdtempSync(join(tmpdir(), 'event-log-'))
    const path = join(directory, 'log')
    const fd = openSync(path, 'w')
    let open = true
    testCleanup(t).after(() => {
      if (open) {
        closeSync(fd)
      }
      rmSync(directory, { recursive: true, force: true })
    })
    processLogOn(t, fd, level)
    return {
      lines() {
        return readFileSync(path, 'utf8')
      },
      records() {
        return readFileSync(path, 'utf8')
          .split('\n')
          .filter((line) => line.length > 0)
          .map((line) => JSON.parse(line) as LogRecord)
      },
      close() {
        if (open) {
          open = false
          closeSync(fd)
        }
      },
    }
  }

  test('a record is one JSON line holding the envelope and its declared fields', (t) => {
    const file = fileLog(t)
    log.info({ event: 'target_health', outcome: 'reachable', elapsedMs: 12 })
    file.close()
    assert.strictEqual(file.lines().split('\n').length, 2)
    const [record] = file.records()
    const { time, ...rest } = record!
    assert.match(String(time), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    assert.deepEqual(rest, {
      level: 'info',
      role: 'web',
      event: 'target_health',
      outcome: 'reachable',
      elapsedMs: 12,
    })
  })

  test('records below the minimum level are not written, lifecycle records included', (t) => {
    const file = fileLog(t, 'error')
    log.info({ event: 'target_health', outcome: 'reachable', elapsedMs: 1 })
    log.warn({ event: 'match_scan_failed', error: new TestFailure('x') })
    log.info({ event: 'web_draining' })
    log.error({ event: 'process_stopped', error: new TestFailure('x') })
    file.close()
    assert.deepEqual(
      file.records().map((record) => record.event),
      ['process_stopped'],
    )
  })

  test('drain progress is written at the default minimum and hidden above it', () => {
    const counts = { running: 0, queued: 0, held_slots: 0, held_lanes: 0 }
    const written = ['info', 'warn'].map((level) => {
      const captured = recording({ level: level as 'info' | 'warn' })
      log.info({
        event: 'vm_agent_drain_waiting',
        ...counts,
        running: 1,
        setting: 'INTAKE_VM_AGENT_DRAIN',
      })
      log.info({ event: 'vm_agent_drain_complete', ...counts, setting: 'INTAKE_VM_AGENT_DRAIN' })
      return captured.records.map((record) => record.event)
    })
    assert.deepEqual(written, [['vm_agent_drain_waiting', 'vm_agent_drain_complete'], []])
  })

  test('INTAKE_LOG_LEVEL names one of the four levels, defaulting to info only when unset', () => {
    assert.strictEqual(parseLogLevel(undefined), 'info')
    assert.strictEqual(parseLogLevel('warn'), 'warn')
    // An empty assignment in an env file is a value, and names no level.
    assert.throws(() => parseLogLevel(''), InvalidLogLevel)
    {
      let thrown: unknown = undefined
      let didThrow = false
      try {
        ;(() => parseLogLevel('verbose'))()
      } catch (error) {
        didThrow = true
        thrown = error
      }
      assert.strictEqual(didThrow, true)
      assert.strictEqual(
        ((error: unknown) => {
          assert.ok(error instanceof InvalidLogLevel)
          assert.strictEqual(error.code, 'invalid_log_level')
          return true
        })(thrown),
        true,
      )
    }
  })

  test('a closed stream stops writing without reaching the caller', (t) => {
    const fd = openSync(join(temporaryDirectory(t), 'log'), 'w')
    closeSync(fd)
    processLogOn(t, fd, 'debug')
    log.info({ event: 'web_draining' })
    log.info({ event: 'web_draining' })
  })

  test('a field the event does not declare is written as given', () => {
    const captured = recording()
    const fields = { outcome: 'reachable', elapsedMs: 'slow', extra: 1 }
    log.info({ event: 'target_health', ...fields })
    const record = single(captured)
    assert.strictEqual(record.outcome, 'reachable')
    assert.strictEqual(record.elapsedMs, 'slow')
    assert.strictEqual(record.extra, 1)
    assert.strictEqual('dropped_fields' in record, false)
  })

  test('strings are clipped at 4096 characters and stacks at 16384, with how much was cut', () => {
    const captured = recording()
    const error = new TestFailure('m'.repeat(5000))
    error.stack = 's'.repeat(20000)
    log.warn({ event: 'match_scan_failed', error })
    const recorded = single(captured).error as ErrorRecord
    assert.strictEqual(recorded.message, `${'m'.repeat(4096)}…[904 more]`)
    assert.strictEqual(recorded.stack, `${'s'.repeat(16384)}…[3616 more]`)
  })

  test('a pg error keeps its message and PostgreSQL fields as the cause of our error', () => {
    // A stand-in shaped as pg-protocol builds one: its `name` is 'error' (messages.js).
    class DatabaseError extends Error {}
    const pg = Object.assign(
      new DatabaseError('duplicate key value violates unique constraint "lots_pkey"'),
      {
        name: 'error',
        code: '23505',
        detail: 'Key (lot_id)=(L-7) already exists.',
        constraint: 'lots_pkey',
        table: 'lots',
      },
    )
    const record = errorRecord(
      new TestFailure('lot write failed', { cause: pg, context: { lot_id: 'L-7' } }),
      'request_failed',
    )
    assert.strictEqual(record.type, 'TestFailure')
    assert.strictEqual(record.code, 'test_failure')
    assert.deepEqual(record.context, { lot_id: 'L-7' })
    const cause = record.cause!
    assert.strictEqual(cause.type, 'DatabaseError')
    assert.strictEqual(cause.name, 'error')
    assert.strictEqual(cause.code, '23505')
    assert.strictEqual(cause.detail, 'Key (lot_id)=(L-7) already exists.')
    assert.strictEqual(cause.constraint, 'lots_pkey')
    assert.strictEqual(cause.table, 'lots')
  })

  test('a system error keeps its syscall, errno, address and port', () => {
    const system = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
      code: 'ECONNREFUSED',
      syscall: 'connect',
      errno: -61,
      address: '127.0.0.1',
      port: 5432,
    })
    const cause = errorRecord(system, 'match_scan_failed').cause!
    assert.strictEqual(cause.code, 'ECONNREFUSED')
    assert.strictEqual(cause.syscall, 'connect')
    assert.strictEqual(cause.errno, -61)
    assert.strictEqual(cause.address, '127.0.0.1')
    assert.strictEqual(cause.port, 5432)
  })

  test('a foreign error is presented as unexpected_error naming the event that caught it', () => {
    const record = errorRecord(new TypeError('boom'), 'request_failed')
    assert.strictEqual(record.type, 'UnexpectedError')
    assert.strictEqual(record.code, 'unexpected_error')
    assert.strictEqual(record.caught_by, 'request_failed')
    assert.strictEqual(record.cause!.type, 'TypeError')
    assert.strictEqual(record.cause!.message, 'boom')
  })

  test('a cause chain is recorded five deep and stops at a repeated error', () => {
    let chain: Error = new Error('root')
    for (let depth = 0; depth < 8; depth += 1) {
      chain = new Error(`level ${depth}`, { cause: chain })
    }
    let node: ErrorRecord | undefined = errorRecord(new TestFailure('top', { cause: chain }), 'x')
    let depth = 0
    while (node?.cause) {
      node = node.cause
      depth += 1
    }
    assert.strictEqual(depth, 5)

    const first = new Error('first')
    const second = new Error('second', { cause: first })
    Object.assign(first, { cause: second })
    const cyclic = errorRecord(new TestFailure('wrap', { cause: first }), 'x')
    assert.strictEqual(cyclic.cause!.message, 'first')
    assert.strictEqual(cyclic.cause!.cause!.message, 'second')
    assert.strictEqual(cyclic.cause!.cause!.cause, undefined)
  })

  test('an AggregateError records its first five errors', () => {
    const aggregate = new AggregateError(
      Array.from({ length: 7 }, (_, index) => new Error(`e${index}`)),
      'many',
    )
    const record = errorRecord(new TestFailure('wrap', { cause: aggregate }), 'x').cause!
    assert.deepEqual(
      record.errors!.map((error) => error.message),
      ['e0', 'e1', 'e2', 'e3', 'e4'],
    )
    assert.strictEqual(record.more_errors, 2)
  })

  test('a thrown string and an error whose getters throw are recorded without throwing', () => {
    assert.deepEqual(errorRecord('plain text', 'x').cause, {
      type: 'non_error',
      message: 'plain text',
    })
    const hostile = new Error('hostile')
    Object.defineProperty(hostile, 'message', {
      get() {
        throw new Error('getter')
      },
    })
    Object.defineProperty(hostile, 'detail', {
      get() {
        throw new Error('getter')
      },
    })
    const cause = errorRecord(hostile, 'x').cause!
    assert.strictEqual(cause.type, 'Error')
    assert.strictEqual(cause.message, undefined)
  })

  test('a record that fits once causes are reduced keeps every cause identity', () => {
    const captured = recording()
    // Each message is 4096 characters JSON writes as six bytes, so removing stacks is not enough.
    const causes = Array.from({ length: 5 }, (_, index) =>
      Object.assign(new Error('\u0001'.repeat(4096)), { code: `c${index}` }),
    )
    const aggregate = new AggregateError(causes, 'many')
    const leading = 'm'.repeat(2000)
    log.warn({ event: 'match_scan_failed', error: new TestFailure(leading, { cause: aggregate }) })
    assert.ok(Buffer.byteLength(captured.lines[0]!) <= MAX_RECORD_BYTES)
    const recorded = single(captured).error as ErrorRecord
    // Step 2 kept the leading error whole; step 3 would have clipped its message.
    assert.strictEqual(recorded.message, leading)
    assert.deepEqual(
      recorded.cause!.errors!.map((error) => [error.code, error.message]),
      [
        ['c0', undefined],
        ['c1', undefined],
        ['c2', undefined],
        ['c3', undefined],
        ['c4', undefined],
      ],
    )
  })

  /** Every binding at the string cap in a character JSON writes as six bytes: too large for any record. */
  const OVERSIZED_BINDINGS = {
    request_id: '\u0001'.repeat(4096),
    batch_id: '\u0001'.repeat(4096),
    lot_id: '\u0001'.repeat(4096),
    session_id: '\u0001'.repeat(4096),
    job_id: '\u0001'.repeat(4096),
  }

  test('a record that cannot fit is cut down to the fixed set, within the byte cap', () => {
    for (const fields of [{ error: new TestFailure('t'.repeat(4096)) }, {}]) {
      const captured = recording()
      withLogContext(OVERSIZED_BINDINGS, () => log.warn({ event: 'match_scan_failed', ...fields }))
      const line = captured.lines[0]!
      assert.ok(Buffer.byteLength(line, 'utf8') <= MAX_RECORD_BYTES)
      const { time: _time, error, truncated_bytes: truncatedBytes, ...rest } = single(captured)
      assert.deepEqual(Object.keys(rest).sort(), [
        'batch_id',
        'event',
        'job_id',
        'level',
        'lot_id',
        'request_id',
        'role',
        'session_id',
      ])
      assert.strictEqual(rest.event, 'match_scan_failed')
      assert.strictEqual(
        rest.request_id,
        `${'\u0001'.repeat(MAX_IDENTITY_CHARS)}…[${4096 - MAX_IDENTITY_CHARS} more]`,
      )
      assert.deepEqual(
        error,
        'error' in fields ? { type: 'TestFailure', code: 'test_failure' } : undefined,
      )
      assert.ok((truncatedBytes as number) > MAX_RECORD_BYTES)
    }
  })

  test('failureRun writes one failed record per run and one recovered record after it', () => {
    const captured = recording()
    const run = failureRun({ failed: 'match_scan_failed', recovered: 'match_scan_recovered' })
    run.succeeded()
    run.failed({ error: new TestFailure('a') })
    run.failed({ error: new TestFailure('b') })
    run.failed({ error: new TestFailure('c') })
    run.succeeded()
    run.succeeded()
    run.failed({ error: new TestFailure('d') })
    assert.deepEqual(
      captured.records.map((record) => [
        record.level,
        record.event,
        (record.error as { message?: string } | undefined)?.message,
      ]),
      [
        ['warn', 'match_scan_failed', 'a'],
        ['info', 'match_scan_recovered', undefined],
        ['warn', 'match_scan_failed', 'd'],
      ],
    )
  })

  test('keyedFailureRun warns once per failing key and recovers each key on its own success', () => {
    const captured = recording()
    const run = keyedFailureRun({
      failed: 'lot_claim_retrying',
      recovered: 'lot_claim_recovered',
    })
    run.failed('a', { error: new TestFailure('a') })
    run.failed('a', { error: new TestFailure('a again') })
    run.failed('b', { error: new TestFailure('b') })
    // A key that never failed, or another key's success, records nothing for b.
    run.succeeded('c', { stage: 'c' })
    run.succeeded('a', { stage: 'a' })
    run.succeeded('a', { stage: 'a twice' })
    // Work that ended for good is forgotten without a recovery, and warns again if it recurs.
    run.gone('b')
    run.failed('b', { error: new TestFailure('b again') })
    assert.deepEqual(
      captured.records.map((record) => [
        record.level,
        record.event,
        (record.error as { message?: string } | undefined)?.message ?? record.stage,
      ]),
      [
        ['warn', 'lot_claim_retrying', 'a'],
        ['warn', 'lot_claim_retrying', 'b'],
        ['info', 'lot_claim_recovered', 'a'],
        ['warn', 'lot_claim_retrying', 'b again'],
      ],
    )
  })

  test('keyedFailureRun keeps its per-key invariants over seeded random event sequences', () => {
    const KEYS = ['a', 'b', 'c']
    for (let seed = 1; seed <= 200; seed += 1) {
      const random = generator(seed)
      const captured = recording()
      const run = keyedFailureRun({
        failed: 'lot_claim_retrying',
        recovered: 'lot_claim_recovered',
      })
      const failing = new Set<string>()
      const steps: string[] = []
      for (let step = 0; step < 60; step += 1) {
        const before = captured.records.length
        const action = random.pick(['failed', 'succeeded', 'gone'] as const)
        const key = random.pick(KEYS)
        steps.push(`${action}:${key}`)
        const context = `seed ${seed}: ${steps.join(' ')}`
        if (action === 'failed') {
          run.failed(key, { error: new TestFailure(key) })
        } else if (action === 'succeeded') {
          run.succeeded(key, { stage: key })
        } else {
          run.gone(key)
        }
        const written = captured.records.slice(before)
        // A key warns only when it starts failing, and recovers only on its own success.
        const expected =
          action === 'failed' && !failing.has(key)
            ? [['lot_claim_retrying', key]]
            : action === 'succeeded' && failing.has(key)
              ? [['lot_claim_recovered', key]]
              : []
        assert.deepEqual(
          written.map((record) => [
            record.event,
            (record.error as { message?: string } | undefined)?.message ?? record.stage,
          ]),
          expected,
          context,
        )
        if (action === 'failed') {
          failing.add(key)
        } else {
          failing.delete(key)
        }
      }
    }
  })

  test('each error class logs its own fixed code', () => {
    const instances: Array<[IntakeError, string]> = [
      [new ProjectionAborted('deadline'), 'projection_aborted'],
      [new CaptureError(409, 'batch_archived'), 'batch_archived'],
      [new ProcessingError('stale'), 'stale'],
      [new CommandPayloadConflict(), 'payload_conflict'],
      [new BlobCorruptError(), 'blob_corrupt'],
      [new SecretStoreError('secret_file_invalid'), 'secret_file_invalid'],
      [new TokenEchoError(), 'target_echoed_token'],
      [new InventoryTransportError(), 'target_redirect_refused'],
      [new BoundedBodyError('timeout'), 'bounded_body_timeout'],
      [new PartSpecError('part_spec_invalid'), 'part_spec_invalid'],
      [new ResearchError('research_source_unavailable'), 'research_source_unavailable'],
      [new DesignationRefusal('designation_target_unknown'), 'designation_target_unknown'],
      [new CutoverBlockedError([]), 'cutover_blocked'],
      [new IdentityReadError(), 'server_identity_unreadable'],
      [new TransferRefusal('transfer_refused', 'refused'), 'transfer_refused'],
      [new DecoderDispatcherBusyError(), 'decoder_dispatch_busy'],
      [new TurnAttemptNotRunning(), 'turn_attempt_not_running'],
      [new SessionCapacityUnavailable(), 'session_capacity_unavailable'],
      [new SupervisorLockLostError(), 'agent_supervisor_lock_lost'],
      [new VersionLimitError(), 'version_limit'],
      [new CatalogReadError('timeout'), 'timeout'],
      [new WalkRefused(), 'walk_refused'],
      [new RawOutputUnavailable(), 'raw_output_unavailable'],
      [new NativeSessionError('turn_failed'), 'turn_failed'],
    ]
    for (const [error, code] of instances) {
      const captured = recording()
      log.warn({ event: 'match_scan_failed', error })
      assert.strictEqual((single(captured).error as ErrorRecord).code, code, error.constructor.name)
    }
    const projection = errorRecord(new ProjectionAborted('closed'), 'live_socket_closed')
    assert.deepEqual(projection.context, { reason: 'closed' })
  })
})
