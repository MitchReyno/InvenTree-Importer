const test = require('node:test')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const { launch, stop } = require('../dev/process.cjs')
const { createLineWriter, formatLogLine, useColor } = require('../dev/log-format.cjs')

const now = () => new Date(2026, 11, 8, 12, 48, 1)

function plain(line, service) {
  return formatLogLine(line, { service, now, color: false })
}

function stripAnsi(text) {
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
}

test('ready tokens, JSON events and Lima logfmt share one line', () => {
  assert.equal(plain('DEV_UI_READY', 'ui'), '12:48:01 info  ui              ready')
  assert.equal(
    plain('{"event":"web_ready","mode":"restricted_local","web":"available"}', 'api'),
    '12:48:01 info  api             web ready  mode=restricted_local web=available',
  )
  assert.equal(
    plain('{"event":"target_health","outcome":"reachable","elapsedMs":120}', 'api'),
    '12:48:01 info  api             target health  outcome=reachable elapsedMs=120',
  )
  assert.equal(plain('DEV_MEDIA_READY', 'media'), '12:48:01 info  media           ready')
  assert.equal(
    plain(
      'Bench Intake session supervisor ready. No session starts until a queued command is claimed.',
      'agents',
    ),
    '12:48:01 info  agents          Bench Intake session supervisor ready. No session starts until a queued command is claimed.',
  )
  assert.equal(
    plain(
      'time="2026-12-08T12:46:27+11:00" level=info msg="Using the existing instance `bench-agent-m1-local`"',
      'limactl',
    ),
    '12:48:01 info  limactl         Using the existing instance `bench-agent-m1-local`',
  )
})

test('a host-agent line nested inside Lima msg is unwrapped once', () => {
  const line =
    'time="2026-12-08T12:46:27+11:00" level=info msg="[hostagent] time=\\"2026-12-08T12:46:27+11:00\\" level=info msg=\\"Removing PID file `/Users/mitch/.lima/bench-agent-m1-local/ha.pid` left behind by a previous boot\\""'
  assert.equal(
    plain(line, 'limactl'),
    '12:48:01 info  limactl         [hostagent] Removing PID file `/Users/mitch/.lima/bench-agent-m1-local/ha.pid` left behind by a previous boot',
  )
})

test('Lima fields stay on the line and empty ones are left off', () => {
  const line =
    'time="2026-12-08T12:46:50+11:00" level=info msg="[hostagent] gvproxy API request" component=services-api endpoint=/services/forwarder/expose local="127.0.0.1:56698" method=POST outcome=success protocol=tcp remote="192.168.5.15:22" source='
  assert.equal(
    plain(line, 'limactl'),
    '12:48:01 info  limactl         [hostagent] gvproxy API request  component=services-api endpoint=/services/forwarder/expose local=127.0.0.1:56698 method=POST outcome=success protocol=tcp remote=192.168.5.15:22',
  )
})

test('failure and retry events choose a level, and a health miss is a warning', () => {
  assert.equal(
    plain('{"event":"web_startup_refused","code":"bad"}', 'api'),
    '12:48:01 error api             web startup refused  code=bad',
  )
  assert.equal(
    plain('{"event":"agent_reap_recheck_retrying"}', 'agents'),
    '12:48:01 warn  agents          agent reap recheck retrying',
  )
  assert.equal(
    plain('{"event":"target_health","outcome":"unreachable","elapsedMs":10}', 'api'),
    '12:48:01 warn  api             target health  outcome=unreachable elapsedMs=10',
  )
  assert.equal(
    plain('Development UI failed.', 'ui'),
    '12:48:01 error ui              Development UI failed.',
  )
})

test('a stop record shows its error and cause beneath one head line', () => {
  const line = JSON.stringify({
    time: new Date(2026, 11, 8, 12, 48, 1).toISOString(),
    level: 'error',
    role: 'dev-media',
    event: 'development_decoder_stopped',
    error: {
      type: 'UnexpectedError',
      message: 'socket hang up',
      caught_by: 'development_decoder_stopped',
      cause: {
        type: 'Error',
        code: 'ECONNRESET',
        message: 'socket hang up',
        stack: 'Error: socket hang up\n    at connect',
      },
    },
  })
  const [head, ...detail] = plain(line, 'media').split('\n')
  assert.match(head, /^12:48:01 error media\s+development decoder stopped/)
  assert.equal(head.includes('role='), false)
  assert.equal(detail.length > 0, true)
  const below = detail.join('\n')
  assert.match(below, /socket hang up/)
  assert.match(below, /ECONNRESET/)
  assert.match(below, /at connect/)
})

test('an envelope record shows its own time and level, and hides its role', () => {
  const time = new Date(2026, 11, 8, 9, 30, 15).toISOString()
  const line = JSON.stringify({
    time,
    level: 'warn',
    role: 'web',
    event: 'target_health',
    outcome: 'reachable',
    elapsedMs: 120,
  })
  assert.equal(
    plain(line, 'api'),
    '09:30:15 warn  api             target health  outcome=reachable elapsedMs=120',
  )
})

test('a record with a message and no event renders as a structured line', () => {
  const time = new Date(2026, 11, 8, 9, 30, 15).toISOString()
  const line = JSON.stringify({
    time,
    level: 'debug',
    role: 'web',
    request_id: 'r-1',
    message: 'Server listening',
    error: { type: 'Error', message: 'socket hang up', stack: 'Error: socket hang up\n    at a' },
  })
  assert.equal(
    plain(line, 'api'),
    [
      '09:30:15 debug api             Server listening  request_id=r-1 error="Error: socket hang up"',
      '    stack: Error: socket hang up',
      '               at a',
    ].join('\n'),
  )
})

test('a record with an event and a message shows the event, then the message', () => {
  const time = new Date(2026, 11, 8, 9, 30, 15).toISOString()
  const line = JSON.stringify({
    time,
    level: 'warn',
    role: 'web',
    event: 'target_health',
    message: 'slower than usual',
    elapsedMs: 120,
  })
  assert.equal(
    plain(line, 'api'),
    '09:30:15 warn  api             target health: slower than usual  elapsedMs=120',
  )
})

test('a message record with no role stays a legacy line on the launcher clock', () => {
  const time = new Date(2026, 11, 8, 9, 30, 15).toISOString()
  assert.equal(
    plain(JSON.stringify({ time, level: 'info', message: 'plain' }), 'api'),
    '12:48:01 info  api             plain',
  )
  assert.equal(
    plain(JSON.stringify({ event: 'web_ready', message: 'kept as a field' }), 'api'),
    '12:48:01 info  api             web ready  message="kept as a field"',
  )
})

test('a record without a time uses the launcher clock, as before', () => {
  assert.equal(
    plain('{"level":"info","role":"web","event":"web_draining"}', 'api'),
    '12:48:01 info  api             web draining',
  )
})

test('an error record shows its type and message on the line, then detail, causes and stack', () => {
  const time = new Date(2026, 11, 8, 9, 30, 15).toISOString()
  const line = JSON.stringify({
    time,
    level: 'error',
    role: 'web',
    event: 'request_failed',
    request_id: '6f1c2b8e-4a1d-4c7e-9b2a-3d4e5f6a7b8c',
    route: '/api/v1/batches/:id',
    error: {
      type: 'CaptureWriteFailed',
      code: 'capture_write_failed',
      message: 'lot write failed',
      context: { lot_id: 'L-7' },
      stack: 'CaptureWriteFailed: lot write failed\n    at save (capture.ts:10)',
      cause: {
        type: 'DatabaseError',
        name: 'error',
        code: '23505',
        message: 'duplicate key value violates unique constraint "lots_pkey"',
        detail: 'Key (lot_id)=(L-7) already exists.',
        stack: 'error: duplicate key\n    at Parser.parseErrorMessage (parser.js:1)',
      },
    },
  })
  const lines = plain(line, 'api').split('\n')
  assert.equal(
    lines[0],
    '09:30:15 error api             request failed  request_id=6f1c2b8e-4a1d-4c7e-9b2a-3d4e5f6a7b8c route=/api/v1/batches/:id error="CaptureWriteFailed capture_write_failed: lot write failed"',
  )
  assert.deepEqual(lines.slice(1), [
    '    context: lot_id=L-7',
    '    cause: DatabaseError 23505: duplicate key value violates unique constraint "lots_pkey"',
    '      detail: Key (lot_id)=(L-7) already exists.',
    '      stack: error: duplicate key',
    '                 at Parser.parseErrorMessage (parser.js:1)',
  ])
})

test('a legacy JSON line keeps the launcher clock and one line, even with a time and a typed object', () => {
  const line = JSON.stringify({
    time: new Date(2026, 11, 8, 9, 30, 15).toISOString(),
    event: 'legacy_event',
    detail: { type: 'Shape', message: 'kept inline' },
  })
  const rendered = plain(line, 'api')
  assert.equal(rendered.includes('\n'), false)
  assert.match(rendered, /^12:48:01 /)
  assert.match(rendered, /detail=/)
})

test('a line that merely contains an equals sign stays prose', () => {
  assert.equal(
    plain('Defaults used: INTAKE_VM_NAME=bench-agent', 'dev'),
    '12:48:01 info  dev             Defaults used: INTAKE_VM_NAME=bench-agent',
  )
})

test('values with spaces are quoted, and incoming colour and carriage returns are removed', () => {
  assert.equal(
    plain('{"event":"note","path":"has space"}', 'api'),
    '12:48:01 info  api             note  path="has space"',
  )
  assert.equal(
    plain('\u001b[32mDEV_UI_READY\u001b[0m', 'ui'),
    '12:48:01 info  ui              ready',
  )
  assert.equal(plain('old\rnew', 'ui'), '12:48:01 info  ui              new')
  assert.equal(plain('   \n', 'ui'), '')
})

test('colour paints time, level, service and fields, and NO_COLOR removes it', () => {
  const colored = formatLogLine(
    '{"event":"web_ready","mode":"restricted_local","web":"available"}',
    { service: 'api', now, color: true },
  )
  assert.equal(
    stripAnsi(colored),
    '12:48:01 info  api             web ready  mode=restricted_local web=available',
  )
  assert.match(colored, /\u001b\[2m12:48:01\u001b\[0m/)
  assert.match(colored, /\u001b\[36minfo\u001b\[0m/)
  assert.match(colored, /\u001b\[1;36mapi\u001b\[0m/)
  assert.match(colored, /\u001b\[2mmode=restricted_local web=available\u001b\[0m/)
  assert.match(
    formatLogLine('{"event":"web_startup_refused","code":"bad"}', {
      service: 'api',
      now,
      color: true,
    }),
    /\u001b\[31merror\u001b\[0m/,
  )
  const env = { NO_COLOR: '1', FORCE_COLOR: '1' }
  assert.equal(useColor({ isTTY: true }, env), false)
  assert.equal(useColor({ isTTY: false }, { FORCE_COLOR: '1' }), true)
  assert.equal(useColor({ isTTY: true }, { FORCE_COLOR: '0' }), false)
  assert.equal(useColor({ isTTY: true }, {}), true)
  assert.equal(useColor({ isTTY: false }, {}), false)
  assert.equal(useColor({ isTTY: true }, { NO_COLOR: '' }), true)
})

test('chunks join into lines, a trailing piece waits, and an over-long line becomes the marker', () => {
  const lines = []
  const writer = createLineWriter((line) => lines.push(line), { maxLineBytes: 16 })
  writer.push('DEV_')
  writer.push('UI_READY\n{"event":"x"}\n')
  assert.deepEqual(lines, ['DEV_UI_READY', '{"event":"x"}'])
  writer.push('partial')
  assert.equal(lines.length, 2)
  writer.flush()
  assert.equal(lines[2], 'partial')
  const overflow = []
  const capped = createLineWriter((line) => overflow.push(line), { maxLineBytes: 2 * 1024 * 1024 })
  capped.push(`${'x'.repeat(2 * 1024 * 1024 + 1)}\n`)
  assert.deepEqual(overflow, ['[dev] line over 2 MiB discarded (2097153 bytes)'])
})

test('an aggregate error shows each of its errors, with their causes', () => {
  const line = JSON.stringify({
    level: 'warn',
    role: 'web',
    event: 'match_scan_failed',
    error: {
      type: 'MatchDeferFailed',
      code: 'match_defer_failed',
      message: 'match_defer_failed',
      cause: {
        type: 'AggregateError',
        message: 'match_defer_failed',
        errors: [
          { type: 'Error', message: 'search_failed' },
          {
            type: 'Error',
            message: 'save failed',
            cause: { type: 'DatabaseError', code: '57P01', message: 'terminating connection' },
          },
        ],
        more_errors: 2,
      },
    },
  })
  const rendered = plain(line, 'api')
  assert.match(rendered, /error 1: Error: search_failed/)
  assert.match(rendered, /error 2: Error: save failed/)
  assert.match(rendered, /cause: DatabaseError 57P01: terminating connection/)
  assert.match(rendered, /and 2 more errors/)
})

test('an envelope record past 8 KB, split across chunks, renders whole with its cause', () => {
  const lines = []
  const writer = createLineWriter((line) => lines.push(line))
  const record = JSON.stringify({
    time: new Date(2026, 11, 8, 9, 30, 15).toISOString(),
    level: 'error',
    role: 'web',
    event: 'request_failed',
    error: {
      type: 'UnexpectedError',
      code: 'unexpected_error',
      cause: {
        type: 'DatabaseError',
        code: '23505',
        message: 'duplicate key',
        detail: 'x'.repeat(9000),
      },
    },
  })
  assert.ok(record.length > 9000)
  // More than 8,192 characters arrive before the newline does.
  writer.push(record.slice(0, 8500))
  assert.equal(lines.length, 0)
  writer.push(record.slice(8500) + '\n')
  assert.equal(lines.length, 1)
  assert.match(plain(lines[0], 'api'), /DatabaseError 23505: duplicate key/)
})

test('launch renders child lines and still watches the original ready text', async () => {
  const previous = process.env.NO_COLOR
  process.env.NO_COLOR = '1'
  const chunks = []
  const original = process.stdout.write
  // The test runner reports through stdout, so the capture has to forward the write.
  process.stdout.write = (chunk, encoding, callback) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk.toString() : String(chunk))
    return original.call(process.stdout, chunk, encoding, callback)
  }
  const script = [
    "process.stdout.write('DEV_MEDIA_READY\\n')",
    "process.stdout.write(JSON.stringify({event:'web_ready',mode:'restricted_local',web:'available'})+'\\n')",
    "process.stderr.write(JSON.stringify({event:'web_startup_refused',code:'bad'})+'\\n')",
    'setInterval(() => {}, 1000)',
  ].join(';')
  let owned
  try {
    owned = launch('demo', process.execPath, ['-e', script], {}, (text) =>
      text.includes('DEV_MEDIA_READY'),
    )
    await owned.ready(5000)
    const deadline = Date.now() + 2000
    while (!chunks.join('').includes('web startup refused') && Date.now() < deadline) {
      await delay(20)
    }
    const output = chunks.join('')
    assert.match(output, /info {2}demo\s+ready/)
    assert.match(output, /info {2}demo\s+web ready {2}mode=restricted_local web=available/)
    assert.match(output, /error demo\s+web startup refused {2}code=bad/)
    assert.doesNotMatch(output, /\[demo\]/)
  } finally {
    process.stdout.write = original
    if (previous === undefined) {
      delete process.env.NO_COLOR
    } else {
      process.env.NO_COLOR = previous
    }
    if (owned) {
      await stop([owned], 5000)
    }
  }
})
