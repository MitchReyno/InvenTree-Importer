import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

// Loads the recorded InvenTree 1.5.0 replies under tests/fixtures/inventree-1.5.0/ and reads the
// pinned API schema, for the recording tests.

export interface RecordedStep {
  request: {
    method: string
    path: string
    token: 'reader' | 'writer' | 'invalid' | 'none'
    /** Task 7's media recordings: through the stack's media proxy, or straight to gunicorn. */
    through?: 'media_proxy' | 'server'
    body?: unknown
  }
  response: {
    status: number
    /** Null when the reply isn't JSON; its bytes are then in `bytes_base64`. */
    body: unknown
    /** Task 7's media recordings keep the headers a download is judged by. */
    headers?: Record<string, string>
    bytes_base64?: string
  }
}

export interface RecordedCase extends RecordedStep {
  source: string
  name: string
}

export interface RecordedSequence {
  source: string
  name: string
  steps: RecordedStep[]
}

const FIXTURES = new URL('../fixtures/inventree-1.5.0/', import.meta.url)
const SCHEMA_TEXT = readFileSync(
  new URL('../../../docs/InvenTree API.yaml', import.meta.url),
  'utf8',
)

function loadFixtures(): unknown[] {
  const names = readdirSync(FIXTURES)
    .filter((name) => name.endsWith('.json'))
    .sort()
  return names.map((name) => JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8')) as unknown)
}

function isSequence(value: unknown): value is RecordedSequence {
  return typeof value === 'object' && value !== null && 'steps' in value
}

const fixtures = loadFixtures()
export const cases = fixtures.filter((value): value is RecordedCase => !isSequence(value))
export const sequences = fixtures.filter(isSequence)

export function caseNamed(name: string): RecordedCase {
  const found = cases.find((entry) => entry.name === name)
  assert.ok(found, `missing recorded case ${name}`)
  return found
}

export function sequenceNamed(name: string): RecordedSequence {
  const found = sequences.find((entry) => entry.name === name)
  assert.ok(found, `missing recorded sequence ${name}`)
  return found
}

export function objectBody(step: RecordedStep): Record<string, unknown> {
  const body = step.response.body
  assert.ok(typeof body === 'object' && body !== null && !Array.isArray(body))
  return body as Record<string, unknown>
}

/** The bytes of a recorded reply that isn't JSON. */
export function replyBytes(step: RecordedStep): Buffer {
  assert.equal(typeof step.response.bytes_base64, 'string', 'expected a recorded byte reply')
  return Buffer.from(step.response.bytes_base64 as string, 'base64')
}

export function firstRow(step: RecordedStep): Record<string, unknown> {
  const body = step.response.body
  assert.ok(Array.isArray(body), 'expected a list reply')
  assert.equal(body.length, 1)
  return body[0] as Record<string, unknown>
}

/** The schema path for a recorded request: no query, numeric segments as `{id}`. */
export function schemaPath(path: string): string {
  const withoutQuery = path.split('?')[0] ?? path
  return withoutQuery.replace(/\/\d+\//g, '/{id}/')
}

/**
 * Response codes the schema declares for one path and method, read by indentation: paths sit
 * at two spaces, methods at four, `responses:` at six and codes at eight.
 */
export function declaredStatuses(path: string, method: string): string[] | undefined {
  const lines = SCHEMA_TEXT.split('\n')
  const pathStart = lines.indexOf(`  ${path}:`)
  if (pathStart === -1) {
    return undefined
  }
  const methodLine = `    ${method.toLowerCase()}:`
  let index = pathStart + 1
  while (index < lines.length && !/^ {2}\S/.test(lines[index] ?? '')) {
    if (lines[index] === methodLine) {
      return statusesFrom(lines, index + 1)
    }
    index += 1
  }
  return undefined
}

function statusesFrom(lines: readonly string[], start: number): string[] {
  const statuses: string[] = []
  let inResponses = false
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (/^ {0,4}\S/.test(line)) {
      break
    }
    if (line === '      responses:') {
      inResponses = true
      continue
    }
    const code = /^ {8}'(\d{3})':$/.exec(line)
    if (inResponses && code?.[1]) {
      statuses.push(code[1])
    }
  }
  return statuses
}
