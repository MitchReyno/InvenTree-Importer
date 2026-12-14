import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify, { type FastifyRequest } from 'fastify'
import { IntakeError } from '#/errors/intake-error.ts'
import {
  InvalidLogLevel,
  MAX_RECORD_BYTES,
  parseLogLevel,
  processLog,
  recordingLog,
  type LogRecord,
} from '#/events/log.ts'
import { errorRecord, type ErrorRecord } from '#/events/error-record.ts'
import { failureRun, keyedFailureRun } from '#/events/failure-run.ts'
import { generator } from '#test/support/continuation.ts'
import { fastifyLogger } from '#/events/fastify-logger.ts'
import { LogRedactor } from '#/redaction/log-redaction.ts'
import { ProjectionAborted } from '#/live/projection-gate.ts'
import { CaptureError } from '#/capture/model.ts'
import { ProcessingError } from '#/processing/model.ts'
import { CommandPayloadConflict } from '#/db/authority.ts'
import { BlobCorruptError } from '#/media/blob-store.ts'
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
import { TurnAttemptNotRunning } from '#/agents/session/slots.ts'
import { SessionCapacityUnavailable } from '#/agents/session/session-adapters.ts'
import { SupervisorLockLostError } from '#/agents/supervisor-fence.ts'
import { VersionLimitError } from '#/agents/shared-vm/credential-versions.ts'
import { CatalogReadError } from '#/agents/model-catalog/normalise.ts'
import { WalkRefused } from '#/agents/raw-output-frames.ts'
import { RawOutputUnavailable } from '#/agents/raw-output-storage.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { describe } from 'node:test'

describe('event-log', () => {
  class TestFailure extends IntakeError {
    readonly code = 'test_failure'
  }

  function single(log: { records: LogRecord[] }) {
    assert.equal(log.records.length, 1)
    return log.records[0]!
  }

  /** A temporary directory removed when the test ends. */
  function temporaryDirectory(t: TestContext) {
    const directory = mkdtempSync(join(tmpdir(), 'event-log-'))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    return directory
  }

  function fileLog(t: TestContext, level: Parameters<typeof processLog>[0]['level'] = 'info') {
    const directory = mkdtempSync(join(tmpdir(), 'event-log-'))
    const path = join(directory, 'log')
    const fd = openSync(path, 'w')
    let open = true
    t.after(() => {
      if (open) {
        closeSync(fd)
      }
      rmSync(directory, { recursive: true, force: true })
    })
    const log = processLog({ role: 'web', level, fd, redactor: new LogRedactor() })
    return {
      log,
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
    file.log.write('target_health', { outcome: 'reachable', elapsedMs: 12 })
    file.close()
    assert.equal(file.lines().split('\n').length, 2)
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

  test('records below the minimum level are not written; lifecycle records always are', (t) => {
    const file = fileLog(t, 'error')
    file.log.write('target_health', { outcome: 'reachable', elapsedMs: 1 })
    file.log.write('match_scan_failed', { error: new TestFailure('x') })
    file.log.write('web_draining')
    file.close()
    assert.deepEqual(
      file.records().map((record) => record.event),
      ['web_draining'],
    )
  })

  test('drain progress is written at the highest minimum, as the cutover waits on it', () => {
    const log = recordingLog({ level: 'error' })
    const counts = { running: 0, queued: 0, held_slots: 0, held_lanes: 0 }
    log.write('vm_agent_drain_waiting', { ...counts, running: 1, setting: 'INTAKE_VM_AGENT_DRAIN' })
    log.write('vm_agent_drain_complete', { ...counts, setting: 'INTAKE_VM_AGENT_DRAIN' })
    assert.deepEqual(
      log.records.map((record) => record.event),
      ['vm_agent_drain_waiting', 'vm_agent_drain_complete'],
    )
  })

  test('a lower level for one record is filtered like any other', () => {
    const log = recordingLog({ level: 'info' })
    log.write('request_completed', { status: 200 }, { level: 'debug' })
    assert.equal(log.records.length, 0)
    const verbose = recordingLog({ level: 'debug' })
    verbose.write('request_completed', { status: 200 }, { level: 'debug' })
    assert.equal(single(verbose).level, 'debug')
  })

  test('INTAKE_LOG_LEVEL names one of the four levels, defaulting to info only when unset', () => {
    assert.equal(parseLogLevel(undefined), 'info')
    assert.equal(parseLogLevel('warn'), 'warn')
    // An empty assignment in an env file is a value, and names no level.
    assert.throws(() => parseLogLevel(''), InvalidLogLevel)
    assert.throws(
      () => parseLogLevel('verbose'),
      (error: unknown) => {
        assert.ok(error instanceof InvalidLogLevel)
        assert.equal(error.code, 'invalid_log_level')
        return true
      },
    )
  })

  test('a child binds its fields to every record, and only declared bindings', () => {
    const log = recordingLog()
    const child = log.child({ request_id: 'r-1', ...({ secret_header: 'x' } as object) })
    child.write('request_aborted', { method: 'GET' })
    const record = single(log)
    assert.equal(record.request_id, 'r-1')
    assert.equal('secret_header' in record, false)
  })

  test('a closed stream stops writing without reaching the caller', (t) => {
    const fd = openSync(join(temporaryDirectory(t), 'log'), 'w')
    closeSync(fd)
    const log = processLog({ role: 'web', level: 'debug', fd, redactor: new LogRedactor() })
    log.write('web_draining')
    log.write('web_draining')
  })

  test('an undeclared or wrongly typed field is dropped and counted', () => {
    const log = recordingLog()
    const fields = { outcome: 'reachable', elapsedMs: 'slow', extra: 1 }
    log.write('target_health', fields as never)
    const record = single(log)
    assert.equal(record.outcome, 'reachable')
    assert.equal('elapsedMs' in record, false)
    assert.equal('extra' in record, false)
    assert.equal(record.dropped_fields, 2)
  })

  test('typechecking refuses an undeclared field and a field of the wrong kind', () => {
    const log = recordingLog()
    // @ts-expect-error `extra` is not declared for target_health.
    log.write('target_health', { extra: 1 })
    // @ts-expect-error `elapsedMs` is a number.
    log.write('target_health', { elapsedMs: 'slow' })
  })

  test('strings are clipped at 4096 characters and stacks at 16384, with how much was cut', () => {
    const log = recordingLog()
    const error = new TestFailure('m'.repeat(5000))
    error.stack = 's'.repeat(20000)
    log.write('match_scan_failed', { error })
    const recorded = single(log).error as ErrorRecord
    assert.equal(recorded.message, `${'m'.repeat(4096)}…[904 more]`)
    assert.equal(recorded.stack, `${'s'.repeat(16384)}…[3616 more]`)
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
    assert.equal(record.type, 'TestFailure')
    assert.equal(record.code, 'test_failure')
    assert.deepEqual(record.context, { lot_id: 'L-7' })
    const cause = record.cause!
    assert.equal(cause.type, 'DatabaseError')
    assert.equal(cause.name, 'error')
    assert.equal(cause.code, '23505')
    assert.equal(cause.detail, 'Key (lot_id)=(L-7) already exists.')
    assert.equal(cause.constraint, 'lots_pkey')
    assert.equal(cause.table, 'lots')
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
    assert.equal(cause.code, 'ECONNREFUSED')
    assert.equal(cause.syscall, 'connect')
    assert.equal(cause.errno, -61)
    assert.equal(cause.address, '127.0.0.1')
    assert.equal(cause.port, 5432)
  })

  test('a foreign error is presented as unexpected_error naming the event that caught it', () => {
    const record = errorRecord(new TypeError('boom'), 'request_failed')
    assert.equal(record.type, 'UnexpectedError')
    assert.equal(record.code, 'unexpected_error')
    assert.equal(record.caught_by, 'request_failed')
    assert.equal(record.cause!.type, 'TypeError')
    assert.equal(record.cause!.message, 'boom')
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
    assert.equal(depth, 5)

    const first = new Error('first')
    const second = new Error('second', { cause: first })
    Object.assign(first, { cause: second })
    const cyclic = errorRecord(new TestFailure('wrap', { cause: first }), 'x')
    assert.equal(cyclic.cause!.message, 'first')
    assert.equal(cyclic.cause!.cause!.message, 'second')
    assert.equal(cyclic.cause!.cause!.cause, undefined)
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
    assert.equal(record.more_errors, 2)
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
    assert.equal(cause.type, 'Error')
    assert.equal(cause.message, undefined)
  })

  test('a record that fits once causes are reduced keeps every cause identity', () => {
    const log = recordingLog()
    // Each message is 4096 characters JSON writes as six bytes, so removing stacks is not enough.
    const causes = Array.from({ length: 5 }, (_, index) =>
      Object.assign(new Error('\u0001'.repeat(4096)), { code: `c${index}` }),
    )
    const aggregate = new AggregateError(causes, 'many')
    const leading = 'm'.repeat(2000)
    log.write('match_scan_failed', { error: new TestFailure(leading, { cause: aggregate }) })
    assert.ok(Buffer.byteLength(log.lines[0]!) <= MAX_RECORD_BYTES)
    const recorded = single(log).error as ErrorRecord
    // Step 2 kept the leading error whole; step 3 would have clipped its message.
    assert.equal(recorded.message, leading)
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

  test('a record that cannot fit falls back to the fixed small record, within the byte cap', () => {
    const log = recordingLog()
    log
      .child(OVERSIZED_BINDINGS)
      .write('match_scan_failed', { error: new TestFailure('t'.repeat(4096)) })
    const line = log.lines[0]!
    assert.ok(Buffer.byteLength(line, 'utf8') <= MAX_RECORD_BYTES)
    const record = single(log)
    assert.ok('record_omitted' in record, line.slice(0, 200))
    assert.deepEqual(record.error, { type: 'TestFailure', code: 'test_failure' })
  })

  test('the fixed small record holds only the base envelope, the leading identity and what was omitted', () => {
    for (const fields of [{ error: new TestFailure('m') }, {}]) {
      const log = recordingLog()
      log.child(OVERSIZED_BINDINGS).write('match_scan_failed', fields)
      const record = single(log)
      const { time: _time, ...rest } = record
      const expected = ['event', 'level', 'record_omitted', 'role']
      assert.deepEqual(
        Object.keys(rest).sort(),
        'error' in fields ? ['error', ...expected] : expected,
      )
      assert.equal(rest.event, 'match_scan_failed')
      const omitted = rest.record_omitted as { bytes: number; errors: number }
      assert.ok(omitted.bytes > MAX_RECORD_BYTES)
      assert.equal(omitted.errors, 'error' in fields ? 1 : 0)
    }
  })

  test('the logging policy keeps detail that holds no credential, byte for byte', () => {
    const redactor = new LogRedactor()
    const samples = [
      'Bearer authentication failed because the header was empty',
      `upload ${'QUJD'.repeat(800)} rejected`,
      'payload {"name":"caf\\u00e9","path":"a\\/b"} refused',
      'Token authentication refused for user mitch',
    ]
    for (const sample of samples) {
      assert.equal(redactor.redact(sample), sample)
    }
  })

  test('a key shape inside a longer word is not a key', () => {
    const redactor = new LogRedactor()
    const text = 'risk-0123456789abcdef0123 and disk-inv-abcdefgh-20261231 stay'
    assert.equal(redactor.redact(text), text)
    assert.equal(redactor.redact('key sk-0123456789abcdef0123'), 'key [redacted: api key]')
  })

  test('a known value holding an escape is redacted raw and JSON-escaped', () => {
    const password = 'pa\\tss-word'
    const key = 'dev\\key\nline-two'
    const redactor = new LogRedactor([
      { value: password, kind: 'database password' },
      { value: key, kind: 'api key' },
    ])
    const startup = `could not connect to postgresql://intake:${password}@db.internal/intake`
    const header = `Invalid character in header content ["x-api-key": ${JSON.stringify(key)}]`
    for (const text of [startup, JSON.stringify(startup), header, JSON.stringify(header)]) {
      const redacted = redactor.redact(text)
      for (const secret of [password, key]) {
        assert.equal(redacted.includes(secret), false, redacted)
        assert.equal(redacted.includes(JSON.stringify(secret).slice(1, -1)), false, redacted)
      }
      assert.match(redacted, /\[redacted: /)
    }
    assert.match(redactor.redact(startup), /db\.internal\/intake$/)
  })

  test('the logging policy removes credentials by value, by shape and after a credential word', () => {
    const redactor = new LogRedactor([{ value: 'ready', kind: 'api key' }])
    assert.equal(
      redactor.redact('Authorization: Token inv-0123456789abcdef0123-20261231'),
      'Authorization: Token [redacted: inventory token]',
    )
    assert.equal(
      redactor.redact('header Bearer abcd1234efgh5678ijkl ended'),
      'header Bearer [redacted: bearer token] ended',
    )
    assert.equal(
      redactor.redact('postgres://intake:s3cret@localhost/intake?password=other1'),
      'postgres://intake:[redacted: database password]@localhost/intake?password=[redacted: database password]',
    )
    assert.equal(redactor.redact('key is ready now'), 'key is [redacted: api key] now')
  })

  test('failureRun writes one failed record per run and one recovered record after it', () => {
    const log = recordingLog()
    const run = failureRun(log, { failed: 'match_scan_failed', recovered: 'match_scan_recovered' })
    run.succeeded()
    run.failed({ error: new TestFailure('a') })
    run.failed({ error: new TestFailure('b') })
    run.failed({ error: new TestFailure('c') })
    run.succeeded()
    run.succeeded()
    run.failed({ error: new TestFailure('d') })
    assert.deepEqual(
      log.records.map((record) => record.event),
      ['match_scan_failed', 'match_scan_recovered', 'match_scan_failed'],
    )
  })

  test('keyedFailureRun warns once per failing key and recovers each key on its own success', () => {
    const log = recordingLog()
    const run = keyedFailureRun(log, {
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
      log.records.map((record) => [
        record.event,
        (record.error as { message?: string } | undefined)?.message ?? record.stage,
      ]),
      [
        ['lot_claim_retrying', 'a'],
        ['lot_claim_retrying', 'b'],
        ['lot_claim_recovered', 'a'],
        ['lot_claim_retrying', 'b again'],
      ],
    )
  })

  test('keyedFailureRun keeps its per-key invariants over seeded random event sequences', () => {
    const KEYS = ['a', 'b', 'c']
    for (let seed = 1; seed <= 200; seed += 1) {
      const random = generator(seed)
      const log = recordingLog()
      const run = keyedFailureRun(log, {
        failed: 'lot_claim_retrying',
        recovered: 'lot_claim_recovered',
      })
      const failing = new Set<string>()
      const steps: string[] = []
      for (let step = 0; step < 60; step += 1) {
        const before = log.records.length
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
        const written = log.records.slice(before)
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

  test('the Fastify adapter writes framework events and never runs Fastify serializers', () => {
    const log = recordingLog()
    const adapter = fastifyLogger(log)
    for (const method of ['info', 'error', 'debug', 'fatal', 'warn', 'trace', 'child'] as const) {
      assert.equal(typeof adapter[method], 'function')
    }
    let serialized = 0
    const wrapped = adapter.child(
      {},
      {
        serializers: {
          req: () => {
            serialized += 1
            return {}
          },
        },
      },
    )
    wrapped.error(
      { err: new TypeError('broke'), req: { headers: { authorization: 'x' } } },
      'handler failed',
    )
    wrapped.trace({ err: new Error('client error') }, 'client error')
    wrapped.fatal('fatal')
    assert.equal(serialized, 0)
    assert.deepEqual(
      log.records.map((record) => record.event),
      ['framework_error', 'framework_debug', 'framework_error'],
    )
    const [first] = log.records
    assert.equal(first!.message, 'handler failed')
    assert.equal((first!.error as ErrorRecord).cause!.message, 'broke')
    assert.equal(JSON.stringify(first).includes('headers'), false)

    const request = adapter.child({ reqId: '6f1c2b8e-4a1d-4c7e-9b2a-3d4e5f6a7b8c' })
    request.info('x')
    assert.equal(log.records.at(-1)!.request_id, '6f1c2b8e-4a1d-4c7e-9b2a-3d4e5f6a7b8c')
    adapter.child({ reqId: 'req-1' }).info('y')
    assert.equal('request_id' in log.records.at(-1)!, false)
  })

  test('Fastify accepts the adapter as its logger instance and never calls its serializers', async () => {
    const log = recordingLog()
    let serialized = 0
    const count = () => {
      serialized += 1
      return { serialized: true }
    }
    const app = Fastify({ loggerInstance: fastifyLogger(log), disableRequestLogging: true })
    // Fastify gives each request a child logger built with these serializers.
    // Fastify reads `logSerializers` at runtime (`fastify/lib/route.js`) but its types omit it, so
    // the options are a variable rather than a literal.
    const route = {
      method: 'GET' as const,
      url: '/',
      logSerializers: { req: count, err: count },
      handler: async (request: FastifyRequest) => {
        request.log.error({ err: new Error('boom'), req: request }, 'handler failed')
        return 'ok'
      },
    }
    app.route(route)
    await app.ready()
    const response = await app.inject({
      method: 'GET',
      url: '/',
      headers: { authorization: 'Bearer header-never-logged' },
    })
    assert.equal(response.statusCode, 200)
    await app.close()
    assert.equal(serialized, 0)
    const [record] = log.records.filter((entry) => entry.event === 'framework_error')
    assert.equal(record!.message, 'handler failed')
    assert.equal((record!.error as ErrorRecord).cause!.message, 'boom')
    assert.equal(JSON.stringify(log.records).includes('header-never-logged'), false)
    assert.equal(JSON.stringify(log.records).includes('serialized'), false)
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
      const log = recordingLog()
      log.write('match_scan_failed', { error })
      assert.equal((single(log).error as ErrorRecord).code, code, error.constructor.name)
    }
    const projection = errorRecord(new ProjectionAborted('closed'), 'live_socket_closed')
    assert.deepEqual(projection.context, { reason: 'closed' })
  })
})
