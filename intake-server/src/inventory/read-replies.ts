import { PositivePk } from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import { BoundedBodyError, readBoundedBody } from '#/capture/bounded-body.ts'
import { storableText } from '#/db/storable-text.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { InventoryTransportError } from './transport.ts'

// How every typed InvenTree read checks a reply before anything in it is used.

export type MatchUnavailableReason =
  'status' | 'redirect' | 'transport' | 'malformed' | 'over_bound'
export type MatchUnavailable = { kind: 'unavailable'; reason: MatchUnavailableReason }
export type MatchRecordResult<Value> =
  { kind: 'found'; value: Value } | { kind: 'not_found' } | MatchUnavailable

export const DETAIL_BODY_MAX_BYTES = 64 * 1024
const TEXT_MAX_CHARACTERS = 2048
const MAX_PK = 9223372036854775807n
const JSON_CONTENT_TYPE = /^application\/json\s*(;.*)?$/i

/** A target answer Match can't use, tagged with why. */
export class Unavailable extends IntakeError {
  readonly code: string

  constructor(readonly reason: MatchUnavailableReason) {
    super(`match_read_${reason}`)
    this.code = `match_read_${reason}`
  }
}

export function malformed(): never {
  throw new Unavailable('malformed')
}

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    malformed()
  }
  return value as Record<string, unknown>
}

export function pk(value: unknown): string {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    malformed()
  }
  return String(value)
}

export function nullablePk(value: unknown): string | null {
  return value === null ? null : pk(value)
}

/** Keeps an absent field absent, since InvenTree's brief Part omits it. */
export function optionalPk(row: Record<string, unknown>, name: string) {
  return Object.hasOwn(row, name) ? { [name]: nullablePk(row[name]) } : {}
}

export function text(value: unknown): string {
  // Text PostgreSQL can't store unchanged, such as NUL or an unpaired surrogate, is refused.
  if (
    typeof value !== 'string' ||
    [...value].length > TEXT_MAX_CHARACTERS ||
    !storableText(value)
  ) {
    malformed()
  }
  return value
}

export function requiredText(value: unknown): string {
  const checked = text(value)
  if (checked.length === 0) {
    malformed()
  }
  return checked
}

export function nullableText(value: unknown): string | null {
  return value === null ? null : text(value)
}

/** InvenTree stores a missing IPN or batch as either "" or null; both mean none. */
export function blankAsNull(value: unknown): string | null {
  const checked = nullableText(value)
  return checked === '' ? null : checked
}

/**
 * Renders a JSON number as a plain decimal string. The shortest round-trip form is the most exact
 * text a double can give; an exponent is expanded so `1e-7` reads `0.0000001`.
 */
export function decimalText(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error('decimal_not_finite')
  }
  const shortest = Object.is(value, -0) ? '0' : String(value)
  const exponent = /^(-?)([0-9])(?:\.([0-9]+))?e([+-][0-9]+)$/.exec(shortest)
  if (!exponent) {
    return shortest
  }
  const [, sign, lead, rest = '', power] = exponent
  const digits = lead + rest
  const point = 1 + Number(power)
  if (point <= 0) {
    return `${sign}0.${'0'.repeat(-point)}${digits}`
  }
  if (point >= digits.length) {
    return `${sign}${digits}${'0'.repeat(point - digits.length)}`
  }
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`
}

export function quantity(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    malformed()
  }
  return decimalText(value)
}

export function flag(value: unknown): boolean {
  return typeof value === 'boolean' ? value : malformed()
}

export async function cancelBody(response: Response) {
  try {
    await response.body?.cancel()
  } catch {
    // The body is being discarded; a failed cancel changes nothing about the outcome.
  }
}

/** Admits only an exact HTTP 200 JSON answer and returns its parsed body. */
export async function jsonBody(response: Response, maxBytes: number, deadlineMs: number) {
  if (response.status >= 300 && response.status < 400) {
    await cancelBody(response)
    throw new Unavailable('redirect')
  }
  if (response.status !== 200 || !response.body) {
    await cancelBody(response)
    throw new Unavailable('status')
  }
  if (!JSON_CONTENT_TYPE.test(response.headers.get('content-type') ?? '')) {
    await cancelBody(response)
    malformed()
  }
  let bytes: Buffer
  try {
    bytes = await readBoundedBody(response.body, maxBytes, deadlineMs)
  } catch (error) {
    if (error instanceof BoundedBodyError && error.reason === 'too_large') {
      throw new Unavailable('over_bound')
    }
    throw new Unavailable('transport')
  }
  try {
    return strictJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes), maxBytes)
  } catch {
    malformed()
  }
}

export function unavailable(error: unknown): MatchUnavailable {
  if (error instanceof Unavailable) {
    return { kind: 'unavailable', reason: error.reason }
  }
  if (error instanceof InventoryTransportError) {
    return { kind: 'unavailable', reason: 'redirect' }
  }
  return { kind: 'unavailable', reason: 'transport' }
}

/** Whether a text is an ID InvenTree can have. */
export function isPk(value: string) {
  return (
    typeof value === 'string' &&
    new RegExp(PositivePk.pattern!).test(value) &&
    BigInt(value) <= MAX_PK
  )
}

export function requirePk(value: string) {
  if (!isPk(value)) {
    throw new Error('read_operation_refused')
  }
}
