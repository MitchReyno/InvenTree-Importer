import { IntakeError, type ContextValue } from '#/errors/intake-error.ts'

/** One error as a log record carries it. */
export interface ErrorRecord {
  type: string
  name?: string
  message?: string
  code?: string
  stack?: string
  detail?: string
  hint?: string
  constraint?: string
  table?: string
  column?: string
  schema?: string
  where?: string
  syscall?: string
  errno?: number
  address?: string
  port?: number
  errcode?: number
  context?: Record<string, ContextValue>
  caught_by?: string
  cause?: ErrorRecord
  errors?: ErrorRecord[]
  more_errors?: number
}

/** How many causes below an error are recorded. */
export const MAX_CAUSE_DEPTH = 5
/** How many of an `AggregateError`'s errors are recorded. */
export const MAX_AGGREGATE_ERRORS = 5
/** How many error records one log value can hold in all, causes and aggregate errors together. */
export const MAX_ERROR_NODES = 20
/** The type recorded for an aggregate's entry that throws when read. */
export const UNREADABLE_ERROR = 'unreadable_error'

const STRING_FIELDS = [
  'detail',
  'hint',
  'constraint',
  'table',
  'column',
  'schema',
  'where',
  'syscall',
  'address',
] as const
const NUMBER_FIELDS = ['errno', 'port', 'errcode'] as const

/** A property read that a throwing getter can't escape from. */
function read(value: object, key: string): unknown {
  try {
    return (value as Record<string, unknown>)[key]
  } catch {
    return undefined
  }
}

function readString(value: object, key: string) {
  const found = read(value, key)
  return typeof found === 'string' ? found : undefined
}

/** The error's class name, so a `pg` error reads `DatabaseError` whatever its `name`. */
function typeOf(error: Error) {
  try {
    const constructorName = (Object.getPrototypeOf(error) as { constructor?: { name?: unknown } })
      ?.constructor?.name
    if (typeof constructorName === 'string' && constructorName.length > 0) {
      return constructorName
    }
  } catch {
    // A hostile prototype is treated as having no class name.
  }
  return readString(error, 'name') ?? 'Error'
}

interface Walk {
  visited: Set<unknown>
  nodes: number
}

function recordOf(value: unknown, depth: number, walk: Walk): ErrorRecord {
  walk.nodes += 1
  walk.visited.add(value)
  if (!(value instanceof Error)) {
    return { type: 'non_error', message: safeString(value) }
  }

  const record: ErrorRecord = { type: typeOf(value) }
  const name = readString(value, 'name')
  if (name !== undefined && name !== record.type) {
    record.name = name
  }
  const message = readString(value, 'message')
  if (message !== undefined) {
    record.message = message
  }
  const code = read(value, 'code')
  if (typeof code === 'string' || typeof code === 'number') {
    record.code = String(code)
  }
  const stack = readString(value, 'stack')
  if (stack !== undefined) {
    record.stack = stack
  }
  for (const key of STRING_FIELDS) {
    const field = readString(value, key)
    if (field !== undefined) {
      record[key] = field
    }
  }
  for (const key of NUMBER_FIELDS) {
    const field = read(value, key)
    if (typeof field === 'number') {
      record[key] = field
    }
  }
  if (value instanceof IntakeError && value.context) {
    record.context = { ...value.context }
  }

  if (value instanceof AggregateError) {
    addAggregateErrors(record, read(value, 'errors'), depth, walk)
  }
  const cause = read(value, 'cause')
  if (cause !== undefined && depth < MAX_CAUSE_DEPTH && !walk.visited.has(cause)) {
    if (walk.nodes < MAX_ERROR_NODES) {
      record.cause = recordOf(cause, depth + 1, walk)
    } else {
      record.more_errors = (record.more_errors ?? 0) + 1
    }
  }
  return record
}

/** An aggregate's entry, or the marker for one that throws when read. */
function readEntry(errors: unknown[], index: number): { entry: unknown } | undefined {
  try {
    return { entry: errors[index] }
  } catch {
    return undefined
  }
}

function addAggregateErrors(record: ErrorRecord, errors: unknown, depth: number, walk: Walk) {
  const count = Array.isArray(errors) ? Number(read(errors, 'length')) : 0
  if (!Array.isArray(errors) || !(count > 0)) {
    return
  }
  const recorded: ErrorRecord[] = []
  let omitted = 0
  for (let index = 0; index < count; index += 1) {
    const fits = index < MAX_AGGREGATE_ERRORS && walk.nodes < MAX_ERROR_NODES
    if (!fits || depth >= MAX_CAUSE_DEPTH) {
      omitted += 1
      continue
    }
    const read = readEntry(errors, index)
    if (!read) {
      walk.nodes += 1
      recorded.push({ type: UNREADABLE_ERROR })
    } else if (walk.visited.has(read.entry)) {
      omitted += 1
    } else {
      recorded.push(recordOf(read.entry, depth + 1, walk))
    }
  }
  if (recorded.length > 0) {
    record.errors = recorded
  }
  if (omitted > 0) {
    record.more_errors = omitted
  }
}

function safeString(value: unknown) {
  try {
    return String(value)
  } catch {
    return '[unprintable value]'
  }
}

/**
 * A thrown value as a log record. One of our own errors leads as it is; anything else is
 * presented as an `UnexpectedError` naming the event that caught it, with the value as its cause,
 * so every record starts with our own error. Never throws.
 */
export function errorRecord(value: unknown, caughtBy: string): ErrorRecord {
  const walk: Walk = { visited: new Set(), nodes: 0 }
  if (value instanceof IntakeError) {
    return recordOf(value, 0, walk)
  }
  walk.nodes += 1
  return {
    type: 'UnexpectedError',
    code: 'unexpected_error',
    caught_by: caughtBy,
    cause: recordOf(value, 1, walk),
  }
}
