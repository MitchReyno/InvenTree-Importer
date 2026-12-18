/**
 * Redacts one child output line before the launcher prints or saves it.
 *
 * Fixed text from the code is never redacted, so a short registered key cannot change a marker:
 * an interface line passes whole, and a JSON record keeps its keys and envelope values. Every
 * other value, and every other line, passes the redactor.
 */

/** Ready markers and prose that services write and the launcher waits for, exactly as written. */
const INTERFACE_LINES = Object.freeze([
  'DEV_UI_READY',
  'DEV_MEDIA_READY',
  'DEV_FAKE_READY',
  'DEV_PROCESSING_READY',
  'DEV_TAILNET_READY',
  'FIGURE_RENDER_READY',
  'Bench Intake session supervisor ready. No session starts until a queued command is claimed.',
  'Bench Intake native agent supervisor ready. No inference starts until a queued command is claimed.',
])

/** `runnerReadyLine` in intake-server/src/review/runner/runner-config.ts, for each runner profile. */
const RUNNER_READY =
  /^Bench Intake manual runner ready \((designated-inventree|owned-disposable)\)\.$/
/** The web process's `web_ready` marker in intake-server/src/main.ts. */
const WEB_READY =
  /^\{"event":"web_ready","mode":"restricted_local","web":"(available|unavailable)"\}$/

const INTERFACE = new Set(INTERFACE_LINES)
/** Envelope keys whose top-level values are fixed text from the code. */
const ENVELOPE_FIXED = new Set(['event', 'level', 'role', 'time'])

function isInterfaceLine(line) {
  return INTERFACE.has(line) || RUNNER_READY.test(line) || WEB_READY.test(line)
}

/** The line parsed as a JSON object, or undefined for anything else. */
function jsonObject(line) {
  if (!line.trimStart().startsWith('{')) {
    return undefined
  }
  try {
    const value = JSON.parse(line)
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined
  } catch {
    return undefined
  }
}

/** Every string in `value` passed through `redact`; keys are kept. */
function redactedValues(value, redact) {
  if (typeof value === 'string') {
    return redact(value)
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactedValues(item, redact))
  }
  if (value !== null && typeof value === 'object') {
    // `fromEntries` defines each key, so a `__proto__` key stays a plain key.
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, redactedValues(child, redact)]),
    )
  }
  return value
}

/**
 * `line` with every credential the redactor knows removed. A JSON object is redacted value by
 * value and reserialized, so it stays valid JSON; it is kept byte for byte when nothing changed.
 */
function redactChildLine(line, redactor) {
  if (isInterfaceLine(line)) {
    return line
  }
  const record = jsonObject(line)
  if (!record) {
    return redactor.redact(line)
  }
  let changed = false
  const redact = (text) => {
    const result = redactor.redact(text)
    if (result !== text) {
      changed = true
    }
    return result
  }
  // TODO(#852): values are redacted without their field name, so a token field's context is lost.
  // TODO(#853): the recursive walk overflows the stack on deeply nested JSON and crashes the launcher.
  const redacted = Object.fromEntries(
    Object.entries(record).map(([key, value]) => [
      key,
      ENVELOPE_FIXED.has(key) && typeof value === 'string' ? value : redactedValues(value, redact),
    ]),
  )
  return changed ? JSON.stringify(redacted) : line
}

module.exports = { redactChildLine, INTERFACE_LINES }
