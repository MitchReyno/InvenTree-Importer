const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const { catalogueLevels, convert } = require('../log-codemod/to-pino.cjs')

const LEVELS = new Map([
  ['scan_failed', 'warn'],
  ['scan_recovered', 'info'],
  ['request_completed', 'info'],
])
const IMPORT = "import { log } from '#/events/log.ts'"

function converted(text) {
  return convert('/src/area/file.ts', text, LEVELS)
}

test('the catalogue gives each event its level', () => {
  const catalogue = resolve(__dirname, '../../intake-server/src/events/catalogue.ts')
  const levels = catalogueLevels(readFileSync(catalogue, 'utf8'))
  assert.equal(levels.get('web_draining'), 'info')
  assert.equal(levels.get('match_scan_failed'), 'warn')
  assert.equal(levels.get('process_stopped'), 'error')
  assert.ok(levels.size > 100)
})

test('an event alone, with literal fields and with a fields value', () => {
  const result = converted(
    [
      "import { pool } from './pool.ts'",
      'export function scan(options: Options) {',
      "  options.log.write('scan_recovered')",
      "  options.log.write('scan_failed', { error, attempt: 2 })",
      "  options.log.write('scan_failed', fields)",
      "  options.log.write('scan_failed', {})",
      '}',
    ].join('\n'),
  )
  assert.equal(
    result.text,
    [
      "import { pool } from './pool.ts'",
      IMPORT,
      'export function scan(options: Options) {',
      "  log.info({ event: 'scan_recovered' })",
      "  log.warn({ event: 'scan_failed', error, attempt: 2 })",
      "  log.warn({ event: 'scan_failed', ...fields })",
      "  log.warn({ event: 'scan_failed' })",
      '}',
    ].join('\n'),
  )
  assert.equal(result.converted, 4)
  assert.deepEqual(result.manual, [])
})

test('fields over several lines keep their layout', () => {
  const result = converted(
    ['this.log.write(', "  'scan_failed',", '  {', '    error,', '    attempt,', '  },', ')'].join(
      '\n',
    ),
  )
  assert.equal(
    result.text,
    [`${IMPORT}`, "log.warn({ event: 'scan_failed', error,", '    attempt, })'].join('\n'),
  )
})

test('a per-call level: fixed, a shorthand and an expression', () => {
  const result = converted(
    [
      "deps.log.write('request_completed', base(), { level: 'debug' })",
      "deps.log.write('request_completed', base(), { level })",
      "deps.log.write('request_completed', base(), { level: quiet ? 'debug' : undefined })",
    ].join('\n'),
  )
  assert.equal(
    result.text,
    [
      IMPORT,
      "log.debug({ event: 'request_completed', ...base() })",
      "log[level ?? 'info']({ event: 'request_completed', ...base() })",
      "log[(quiet ? 'debug' : undefined) ?? 'info']({ event: 'request_completed', ...base() })",
    ].join('\n'),
  )
})

test('a logger parameter the rewrite leaves unused keeps its place under an underscore', () => {
  const result = converted(
    [
      "import { discardLog, type EventLog } from '#/events/log.ts'",
      'export function scan(pool: Pool, log: EventLog = discardLog()) {',
      "  log.write('scan_failed', { error })",
      '}',
      'export function other({ pool, runLog }: Options) {',
      "  runLog.write('scan_recovered')",
      '}',
    ].join('\n'),
  )
  assert.equal(
    result.text,
    [
      "import { log, discardLog, type EventLog } from '#/events/log.ts'",
      'export function scan(pool: Pool, _log: EventLog = discardLog()) {',
      "  log.warn({ event: 'scan_failed', error })",
      '}',
      'export function other({ pool, runLog: _runLog }: Options) {',
      "  log.info({ event: 'scan_recovered' })",
      '}',
    ].join('\n'),
  )
  assert.deepEqual(result.manual, [])
})

test('a parameter named log that is still passed on is renamed wherever it is used', () => {
  const result = converted(
    [
      "import type { EventLog } from '#/events/log.ts'",
      'export function scan(pool: Pool, log: EventLog) {',
      "  log.write('scan_failed', { error })",
      '  next(pool, log)',
      '  return build({ pool, log })',
      '}',
    ].join('\n'),
  )
  assert.equal(
    result.text,
    [
      "import type { EventLog } from '#/events/log.ts'",
      IMPORT,
      'export function scan(pool: Pool, _log: EventLog) {',
      "  log.warn({ event: 'scan_failed', error })",
      '  next(pool, _log)',
      '  return build({ pool, log: _log })',
      '}',
    ].join('\n'),
  )
})

/** Every name the text declares as `log`, other than through an import. */
function localLogBindings(text) {
  const ts = require('typescript')
  const source = ts.createSourceFile('file.ts', text, ts.ScriptTarget.Latest, true)
  const found = []
  const visit = (node) => {
    const declares =
      ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)
    if (declares && ts.isIdentifier(node.name) && node.name.text === 'log') {
      found.push(node.getText(source))
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

test('a local named log that the rewrite leaves unused is renamed, so calls reach the import', () => {
  for (const binding of ['const log = target.log', 'const { log } = target']) {
    const result = converted(
      [
        'export function read(target: Target) {',
        `  ${binding}`,
        '  try {',
        '    return target.read()',
        '  } catch (error) {',
        "    log.write('scan_failed', { error })",
        '    return undefined',
        '  }',
        '}',
      ].join('\n'),
    )
    assert.equal(result.converted, 1)
    assert.deepEqual(localLogBindings(result.text), [], result.text)
    assert.match(result.text, /log\.warn\(\{ event: 'scan_failed', error \}\)/)
    assert.ok(result.text.startsWith(IMPORT), result.text)
    assert.deepEqual(result.manual, ['2: `log` is no longer used; remove it'])
  }
})

test('a logger with another name that is still passed on keeps its name', () => {
  const text = [
    IMPORT,
    'export function scan(runLog: EventLog) {',
    "  runLog.write('scan_failed', { error })",
    '  next(runLog)',
    '}',
  ].join('\n')
  const result = converted(text)
  assert.equal(
    result.text,
    text.replace(
      "runLog.write('scan_failed', { error })",
      "log.warn({ event: 'scan_failed', error })",
    ),
  )
})

test('a logger passed to a failure-run helper becomes undefined', () => {
  const result = converted(
    [
      IMPORT,
      'export function watch(log: EventLog) {',
      "  const run = failureRun(log, { failed: 'scan_failed', recovered: 'scan_recovered' })",
      "  const keyed = keyedFailureRun(undefined, { failed: 'scan_failed', recovered: 'scan_recovered' })",
      '}',
    ].join('\n'),
  )
  assert.equal(
    result.text,
    [
      IMPORT,
      'export function watch(_log: EventLog) {',
      "  const run = failureRun(undefined, { failed: 'scan_failed', recovered: 'scan_recovered' })",
      "  const keyed = keyedFailureRun(undefined, { failed: 'scan_failed', recovered: 'scan_recovered' })",
      '}',
    ].join('\n'),
  )
  assert.equal(result.converted, 1)
})

test('what it cannot rewrite is left as written and named by line', () => {
  const text = [
    'export function scan(options: Options) {',
    '  const log = options.log ?? discardLog()',
    "  log.write('scan_recovered')",
    "  options.log.child({ batch_id }).write('scan_failed', { error })",
    "  options.log.write('scan_failed', {}, extra)",
    "  socket.write('scan_failed')",
    "  stream.write('READY')",
    '  options.log.write(event, fields)',
    '  stream.write(chunk)',
    '}',
  ].join('\n')
  const result = converted(text)
  assert.deepEqual(result.manual, [
    '4: a child logger; give its fields through a context',
    '5: options the rewrite does not know',
    '8: an event chosen when the call runs',
    '2: `log` is no longer used; remove it',
  ])
  assert.equal(result.converted, 2)
  assert.match(
    result.text,
    /options\.log\.child\(\{ batch_id \}\)\.write\('scan_failed', \{ error \}\)/,
  )
  assert.match(result.text, /stream\.write\('READY'\)/)
})

test('a file with no logger call is returned unchanged', () => {
  const text = "export const ready = () => stream.write('READY')\n"
  assert.deepEqual(converted(text), { text, converted: 0, manual: [] })
})
