/**
 * One terminal line for the development launcher's service and command logs.
 *
 * Children keep writing their own text (`DEV_UI_READY`, JSON events, Lima logfmt). Startup watches
 * that text. This module only renders a copy for the terminal: local time, level, service, message,
 * then `key=value` fields. Colour follows the terminal, `NO_COLOR` and `FORCE_COLOR`.
 */
const LEVEL_WIDTH = 5
const SERVICE_WIDTH = 15
const LEVELS = new Set(['debug', 'info', 'warn', 'error'])
/** Level and time are the columns, so they are not repeated as fields. */
const COLUMN_FIELDS = new Set(['level', 'lvl', 'time', 'ts', 'timestamp'])
const LEVEL_COLOR = { debug: '2', info: '36', warn: '33', error: '31' }
const SERVICE_COLOR = {
  api: '36',
  ui: '34',
  media: '35',
  agents: '32',
  inventory: '33',
  processing: '34',
  apply: '32',
  tailnet: '36',
  'tailscale-serve': '36',
  limactl: '33',
  setup: '37',
  docker: '34',
}

/** Ready tokens are signals, not sentences. The service column already names the process. */
const READY_MESSAGE = new Map([
  ['DEV_UI_READY', 'ready'],
  ['DEV_MEDIA_READY', 'ready'],
  ['DEV_FAKE_READY', 'ready'],
  ['DEV_PROCESSING_READY', 'ready'],
  ['DEV_TAILNET_READY', 'ready'],
  ['FIGURE_RENDER_READY', 'figure render ready'],
])

/** A non-empty `NO_COLOR` wins, including over `FORCE_COLOR`. An empty value leaves colour alone. */
function useColor(stream, env = process.env) {
  if (typeof env.NO_COLOR === 'string' && env.NO_COLOR !== '') {
    return false
  }
  if (env.FORCE_COLOR === '0') {
    return false
  }
  if (typeof env.FORCE_COLOR === 'string' && env.FORCE_COLOR !== '') {
    return true
  }
  return stream?.isTTY === true
}

function normalizeLevel(value) {
  if (typeof value !== 'string' && typeof value !== 'number') {
    return null
  }
  const level = String(value).toLowerCase()
  if (level === 'warning') {
    return 'warn'
  }
  if (level === 'fatal' || level === 'panic' || level === 'dpanic') {
    return 'error'
  }
  return LEVELS.has(level) ? level : null
}

function inferLevel(event, fields) {
  if (/_(failed|refused|stopped)$/.test(event)) {
    return 'error'
  }
  if (/_retrying$/.test(event)) {
    return 'warn'
  }
  if (fields.outcome === 'unreachable' || fields.outcome === 'failed') {
    return 'warn'
  }
  return 'info'
}

function humanizeEvent(event) {
  return event.replaceAll('_', ' ')
}

/** The last segment of a carriage-return progress update is the line worth showing. */
function visibleLine(line) {
  const withoutReturn = line.endsWith('\r') ? line.slice(0, -1) : line
  const splitAt = withoutReturn.lastIndexOf('\r')
  return splitAt === -1 ? withoutReturn : withoutReturn.slice(splitAt + 1)
}

function stripAnsi(text) {
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
}

/**
 * Logfmt, or null when the line is not only `key=value` pairs. Quoted values keep their spaces
 * and `\"` escapes, which is how Lima nests a host-agent line inside `msg`.
 */
function parseLogfmt(line) {
  const values = {}
  const order = []
  let index = 0
  while (index < line.length) {
    while (line[index] === ' ') {
      index += 1
    }
    if (index >= line.length) {
      break
    }
    const equals = line.indexOf('=', index)
    if (equals <= index) {
      return null
    }
    const key = line.slice(index, equals)
    if (!/^[A-Za-z_][\w.-]*$/.test(key)) {
      return null
    }
    index = equals + 1
    let value = ''
    if (line[index] === '"') {
      index += 1
      let closed = false
      while (index < line.length) {
        const char = line[index]
        if (char === '\\') {
          if (index + 1 >= line.length) {
            return null
          }
          value += line[index + 1]
          index += 2
          continue
        }
        if (char === '"') {
          closed = true
          index += 1
          break
        }
        value += char
        index += 1
      }
      if (!closed) {
        return null
      }
    } else {
      const start = index
      while (index < line.length && line[index] !== ' ') {
        index += 1
      }
      value = line.slice(start, index)
    }
    if (!(key in values)) {
      order.push(key)
    }
    values[key] = value
  }
  return order.length === 0 ? null : { order, values }
}

function fieldsFrom(order, values, usedAsMessage) {
  const fields = {}
  for (const key of order) {
    if (COLUMN_FIELDS.has(key) || key === usedAsMessage) {
      continue
    }
    fields[key] = values[key]
  }
  return fields
}

function logfmtRecord(parsed) {
  const level = normalizeLevel(parsed.values.level ?? parsed.values.lvl)
  const message = parsed.values.msg ?? parsed.values.message
  if (!level || typeof message !== 'string') {
    return null
  }
  const usedAsMessage = typeof parsed.values.msg === 'string' ? 'msg' : 'message'
  return { level, message, fields: fieldsFrom(parsed.order, parsed.values, usedAsMessage) }
}

/** Lima puts a second logfmt line, prefixed with `[hostagent]`, inside the outer `msg`. */
function unwrapEmbedded(message, fields) {
  const bracket = /^(\[[^\]]+\]\s+)(.*)$/.exec(message)
  if (!bracket) {
    return { message, fields }
  }
  const parsed = parseLogfmt(bracket[2])
  const inner = parsed ? logfmtRecord(parsed) : null
  if (!inner) {
    return { message, fields }
  }
  return { message: `${bracket[1]}${inner.message}`, fields: { ...fields, ...inner.fields } }
}

function jsonRecord(line) {
  if (!line.startsWith('{') || !line.endsWith('}')) {
    return null
  }
  let value
  try {
    value = JSON.parse(line)
  } catch {
    return null
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const event = typeof value.event === 'string' ? value.event : null
  let message = null
  let usedAsMessage = null
  if (event !== null) {
    message = humanizeEvent(event)
    usedAsMessage = 'event'
  } else if (typeof value.message === 'string') {
    message = value.message
    usedAsMessage = 'message'
  } else if (typeof value.msg === 'string') {
    message = value.msg
    usedAsMessage = 'msg'
  }
  if (message === null) {
    return null
  }
  const fields = fieldsFrom(Object.keys(value), value, usedAsMessage)
  const explicit = normalizeLevel(value.level ?? value.lvl)
  // Only the server's envelope gets its own clock, a hidden role and error rendering; every
  // other JSON line renders as it always has.
  const envelope = isEnvelope(value, explicit)
  if (envelope && event !== null && typeof value.message === 'string') {
    message = `${message}: ${value.message}`
    delete fields.message
  }
  const errors = []
  if (envelope) {
    for (const [key, field] of Object.entries(fields)) {
      if (isErrorRecord(field)) {
        errors.push(field)
        fields[key] = errorSummary(field)
      }
    }
    // The service label already names the process, so an envelope's role adds nothing.
    delete fields.role
  }
  return {
    level: explicit ?? inferLevel(event ?? '', fields),
    message,
    fields,
    time: envelope ? recordTime(value.time) : null,
    errors,
  }
}

/** The server's log envelope: a known level and a role, with an event, a message or both. */
// TODO(#706): checks a normalized level, so a legacy `lvl` line passes as an envelope.
function isEnvelope(value, level) {
  const labelled = typeof value.event === 'string' || typeof value.message === 'string'
  return labelled && level !== null && typeof value.role === 'string'
}

/** A record's own ISO time, or null when it has none. */
function recordTime(value) {
  if (typeof value !== 'string') {
    return null
  }
  const time = new Date(value)
  return Number.isNaN(time.getTime()) ? null : time
}

/** An error record as the server's log layer writes one. */
function isErrorRecord(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value.type === 'string'
  )
}

/** `Type code: message`, the one line an error gets beside its record. */
function errorSummary(error) {
  const identity = error.code === undefined ? error.type : `${error.type} ${error.code}`
  return typeof error.message === 'string' ? `${identity}: ${error.message}` : identity
}

/** Lines of `text` after the first, indented to start under it. */
function continued(prefix, text) {
  const [first, ...rest] = String(text).split('\n')
  const pad = ' '.repeat(prefix.length)
  return [`${prefix}${first}`, ...rest.map((line) => `${pad}${line}`)]
}

/** The deepest error on the main `cause` chain that carries a stack; not always where it began. */
function deepestStack(error) {
  let found = typeof error.stack === 'string' ? error : null
  for (let node = error.cause; isErrorRecord(node); node = node.cause) {
    if (typeof node.stack === 'string') {
      found = node
    }
  }
  return found
}

/**
 * The lines shown under an error record: its context and detail, then each aggregate error and
 * each cause in turn, one step deeper, and the stack of the deepest error in the main chain.
 */
function errorLines(error) {
  const lines = []
  const withStack = deepestStack(error)
  const walk = (node, depth, label) => {
    const indent = ' '.repeat(4 + depth * 2)
    if (label !== null) {
      lines.push(`${indent.slice(2)}${label}: ${errorSummary(node)}`)
    }
    if (node.context && typeof node.context === 'object') {
      lines.push(`${indent}context: ${renderFields(node.context)}`)
    }
    if (typeof node.detail === 'string') {
      lines.push(...continued(`${indent}detail: `, node.detail))
    }
    if (node === withStack) {
      lines.push(...continued(`${indent}stack: `, node.stack))
    }
    const children = Array.isArray(node.errors) ? node.errors.filter(isErrorRecord) : []
    children.forEach((child, index) => walk(child, depth + 1, `error ${index + 1}`))
    if (typeof node.more_errors === 'number' && node.more_errors > 0) {
      lines.push(`${indent}and ${node.more_errors} more errors`)
    }
    if (isErrorRecord(node.cause)) {
      walk(node.cause, depth + 1, 'cause')
    }
  }
  walk(error, 0, null)
  return lines.map(flattenMessage)
}

function proseRecord(line) {
  const level = /\b(failed|refused|failure|error)\b/i.test(line) ? 'error' : 'info'
  return { level, message: line, fields: {} }
}

function parseRecord(line) {
  const ready = READY_MESSAGE.get(line)
  if (ready) {
    return { level: 'info', message: ready, fields: {} }
  }
  const json = jsonRecord(line)
  if (json) {
    return json
  }
  const parsed = parseLogfmt(line)
  const logfmt = parsed ? logfmtRecord(parsed) : null
  if (logfmt) {
    const unwrapped = unwrapEmbedded(logfmt.message, logfmt.fields)
    return { level: logfmt.level, message: unwrapped.message, fields: unwrapped.fields }
  }
  return proseRecord(line)
}

function renderValue(value) {
  if (value === undefined || value === null || value === '') {
    return null
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  if (typeof value === 'string') {
    return value
  }
  try {
    return JSON.stringify(value)
  } catch {
    return null
  }
}

function renderField(key, value) {
  const text = renderValue(value)
  if (text === null || text === '') {
    return null
  }
  const bare = /^[A-Za-z0-9_./:@+-]+$/.test(text)
  const shown = bare ? text : `"${escapeField(text)}"`
  return `${key}=${shown}`
}

/** A field stays inside its quotes, so a stack trace cannot open a second terminal line. */
function escapeField(text) {
  return text
    .replaceAll('\\', '\\\\')
    .replaceAll('\r', '\\r')
    .replaceAll('\n', '\\n')
    .replaceAll('"', '\\"')
}

// TODO(#719): other decoded control characters, such as ESC, reach the terminal unescaped.
/** The message column is not quoted, so a carriage return there would erase the prefix. */
function flattenMessage(text) {
  return text.replaceAll('\r', '\\r').replaceAll('\n', '\\n')
}

function renderFields(fields) {
  const parts = []
  for (const [key, value] of Object.entries(fields)) {
    const rendered = renderField(key, value)
    if (rendered) {
      parts.push(rendered)
    }
  }
  return parts.join(' ')
}

function paint(text, code, color) {
  if (!color || text.length === 0) {
    return text
  }
  return `\u001b[${code}m${text}\u001b[0m`
}

function formatClock(date) {
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  const seconds = String(date.getSeconds()).padStart(2, '0')
  return `${hours}:${minutes}:${seconds}`
}

/** Blank once ANSI and carriage returns are removed, so a progress wipe does not become a line. */
function formatLogLine(line, { service, color = false, now = () => new Date() } = {}) {
  const visible = stripAnsi(visibleLine(line)).trim()
  if (visible.length === 0 || !service) {
    return ''
  }
  const record = parseRecord(visible)
  const levelName = record.level
  const levelPad = ' '.repeat(LEVEL_WIDTH - levelName.length)
  const servicePad = ' '.repeat(Math.max(0, SERVICE_WIDTH - service.length))
  const fields = renderFields(record.fields)
  const fieldText = fields.length > 0 ? `  ${paint(fields, '2', color)}` : ''
  const head = [
    paint(formatClock(record.time ?? now()), '2', color),
    `${paint(levelName, LEVEL_COLOR[levelName], color)}${levelPad}`,
    `${paint(service, `1;${SERVICE_COLOR[service] ?? '37'}`, color)}${servicePad}`,
  ].join(' ')
  const detail = (record.errors ?? []).flatMap(errorLines)
  return [`${head} ${flattenMessage(record.message)}${fieldText}`, ...detail].join('\n')
}

/** The longest child line the launcher holds, in UTF-8 bytes. Longer lines are discarded whole. */
const MAX_CHILD_LINE_BYTES = 1024 * 1024
const MIB = 1024 * 1024

/** The fixed line that stands in for a discarded one. */
function discardMarker(bytes, maxLineBytes = MAX_CHILD_LINE_BYTES) {
  const limit = maxLineBytes % MIB === 0 ? `${maxLineBytes / MIB} MiB` : `${maxLineBytes} bytes`
  return `[dev] line over ${limit} discarded (${bytes} bytes)`
}

/**
 * Splits a stream into whole lines, however the pipe splits it. A line is held until its newline
 * or the stream's end, up to `maxLineBytes`; a longer line is never cut, so a redactor always sees
 * a credential whole. It is dropped and reported to `onDiscard` with its size.
 */
function createLineWriter(onLine, { maxLineBytes = MAX_CHILD_LINE_BYTES, onDiscard } = {}) {
  let pending = ''
  // Bytes already dropped from the line in progress; zero while it is still held.
  let dropped = 0
  const discard = onDiscard ?? ((bytes) => onLine(discardMarker(bytes, maxLineBytes)))

  function finish(line) {
    const bytes = dropped + Buffer.byteLength(line)
    dropped = 0
    if (bytes > maxLineBytes) {
      discard(bytes)
    } else if (line.length > 0) {
      onLine(line)
    }
  }

  return {
    push(chunk) {
      pending += chunk
      let newline = pending.indexOf('\n')
      while (newline !== -1) {
        finish(pending.slice(0, newline))
        pending = pending.slice(newline + 1)
        newline = pending.indexOf('\n')
      }
      // A UTF-16 unit is at most three UTF-8 bytes, so short text skips the byte count.
      if (pending.length * 3 > maxLineBytes && Buffer.byteLength(pending) > maxLineBytes) {
        dropped += Buffer.byteLength(pending)
        pending = ''
      }
    },
    flush() {
      if (pending.length > 0 || dropped > 0) {
        finish(pending)
        pending = ''
      }
    },
  }
}

/** A command's own lines, in the same shape as service logs. No writer means the caller discards them. */
// TODO(#854): these lines skip the launcher's redaction and saved logs.
function commandLogger(write, service) {
  if (!write) {
    return undefined
  }
  const color = useColor(process.stderr)
  return (line) => {
    const rendered = formatLogLine(line, { service, color })
    if (rendered.length > 0) {
      write.err(`${rendered}\n`)
    }
  }
}

module.exports = {
  commandLogger,
  createLineWriter,
  discardMarker,
  formatLogLine,
  useColor,
}
