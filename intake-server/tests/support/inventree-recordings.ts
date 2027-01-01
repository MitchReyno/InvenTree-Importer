import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

// Loads the recorded InvenTree replies under tests/fixtures/inventree-<version>/, with the statuses
// each version's API schema declares. The unqualified exports are the 1.5.0 recordings.

export interface RecordedStep {
  request: {
    method: string
    path: string
    token: 'reader' | 'writer' | 'invalid' | 'none' | 'minimal' | 'admin' | 'no_view' | 'sign_in'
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

const fixtureFile = (name: string) => new URL(`../fixtures/${name}`, import.meta.url)

function isSequence(value: RecordedCase | RecordedSequence): value is RecordedSequence {
  return 'steps' in value
}

function named<T extends { name: string }>(entries: readonly T[], name: string): T {
  const found = entries.find((entry) => entry.name === name)
  assert.ok(found, `missing recording ${name}`)
  return found
}

export function recordingsOf(version: '1.5.0' | '1.7.8') {
  const folder = fixtureFile(`inventree-${version}/`)
  const fixtures = readdirSync(folder)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map(
      (name) =>
        JSON.parse(readFileSync(new URL(name, folder), 'utf8')) as RecordedCase | RecordedSequence,
    )
  const cases = fixtures.filter((value): value is RecordedCase => !isSequence(value))
  const sequences = fixtures.filter(isSequence)
  return {
    cases,
    sequences,
    caseNamed: (name: string) => named(cases, name),
    sequenceNamed: (name: string) => named(sequences, name),
  }
}

export const { cases, sequences, caseNamed, sequenceNamed } = recordingsOf('1.5.0')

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

const DECLARED_1_5_0 = JSON.parse(
  readFileSync(fixtureFile('inventree-1.5.0-statuses.json'), 'utf8'),
) as { statuses: Record<string, string[]> }

/** Response codes the 1.5.0 schema declares for one recorded path and method. */
export function declaredStatuses(path: string, method: string): string[] | undefined {
  return DECLARED_1_5_0.statuses[`${method} ${path}`]
}

/** The API schema in `docs/`, whose version the recordings of the supported release follow. */
export function currentSchema() {
  const lines = readFileSync(
    new URL('../../../docs/InvenTree API.yaml', import.meta.url),
    'utf8',
  ).split('\n')
  return {
    version: /^ {2}version: '(\d+)'$/m.exec(lines.slice(0, 20).join('\n'))?.[1],

    /**
     * Response codes declared for one path and method, read by indentation: paths sit at two
     * spaces, methods at four, `responses:` at six and codes at eight.
     */
    declaredStatuses(path: string, method: string): string[] | undefined {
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
    },
  }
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
