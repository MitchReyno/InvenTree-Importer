import type { LogRedactor } from '#/redaction/log-redaction.ts'
import { processRedactor } from '#/redaction/secrets.ts'
import { TURN_CLAIMED_MARKER } from '#/agents/shared-vm/turns/turn-claimed.ts'
import { writeWhole } from './log.ts'

/** The stream an interface line goes to, which its reader expects. */
export type InterfaceStream = 'stdout' | 'stderr'

const FDS: Record<InterfaceStream, number> = { stdout: 1, stderr: 2 }

/**
 * A fixed line another program waits for, such as a ready marker or `bench-turn-claimed`, written
 * exactly as given. It is fixed text from the code, so it is never redacted.
 */
export function writeMarker(stream: InterfaceStream, text: string) {
  writeWhole(FDS[stream], `${text}\n`)
}

/** The guest's report that the coordinator has claimed its connection, which the relay waits for. */
export function writeTurnClaimed() {
  writeMarker('stderr', TURN_CLAIMED_MARKER)
}

/**
 * A command's JSON result, read by a script or test, in its keys' order. Its keys and any `event`
 * are fixed; every other string value is dynamic, so it is redacted.
 */
export function writeResult(
  stream: InterfaceStream,
  result: Record<string, unknown>,
  redactor: LogRedactor = processRedactor(),
) {
  // TODO(#780): machine values such as paths and timestamps are redacted like free text.
  const values = Object.entries(result).map(([key, value]) => [
    key,
    key === 'event' ? value : redacted(value, redactor),
  ])
  writeWhole(FDS[stream], `${JSON.stringify(Object.fromEntries(values))}\n`)
}

function redacted(value: unknown, redactor: LogRedactor): unknown {
  if (typeof value === 'string') {
    return redactor.redact(value)
  }
  if (Array.isArray(value)) {
    return value.map((item) => redacted(item, redactor))
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, redacted(child, redactor)]),
    )
  }
  return value
}
