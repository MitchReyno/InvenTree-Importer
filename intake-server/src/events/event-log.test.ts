import { useSystemClock } from '#test/support/clocks.ts'
import { startLogCapture } from '#test/support/logs.ts'
import { assert, afterEach, describe, test, type TestContext } from 'vitest'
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
import { WalkRefused } from '#/agents/raw-output/frames.ts'
import { RawOutputUnavailable } from '#/agents/raw-output/storage.service.ts'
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

  test('progress records are written at the default minimum and hidden above it', () => {
    const written = ['info', 'warn'].map((level) => {
      const captured = recording({ level: level as 'info' | 'warn' })
      log.info({ event: 'vm_turn_capacity', memory_mib: 4096, turns: 2 })
      log.info({ event: 'examine_trigger_recovered', batch_id: 'batch-1' })
      return captured.records.map((record) => record.event)
    })
    assert.deepEqual(written, [['vm_turn_capacity', 'examine_trigger_recovered'], []])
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
