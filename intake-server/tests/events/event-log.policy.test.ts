import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe } from 'node:test'

describe('event-log', () => {
  const SOURCE = join(import.meta.dirname, '../../src')

  /** Every `class X extends Error` in the server's source. */
  function sourceFiles(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true, recursive: true })
      .filter(
        (entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts'),
      )
      .map((entry) => join(entry.parentPath, entry.name))
  }

  test('every error class in the server extends IntakeError', () => {
    const offenders = sourceFiles(SOURCE).filter((file) =>
      /\bclass\s+\w+\s+extends\s+Error\b/.test(readFileSync(file, 'utf8')),
    )
    assert.deepEqual(
      offenders.map((file) => relative(SOURCE, file)),
      ['errors/intake-error.ts'],
    )
  })

  /** Files allowed to write a role password into SQL or read a mounted secret until task 4 moves them. */
  const SECRET_SITES_PENDING = [
    'dev/agent-writer.ts',
    'dev/local-writer.ts',
    'dev/readonly-setup.ts',
    'dev/setup.ts',
    'operations/deployment-provision.ts',
  ]

  test('role passwords and mounted secrets are handled only by the secrets module', () => {
    const offenders = sourceFiles(SOURCE)
      .filter((file) => /PASSWORD '|\/run\/secrets/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(SOURCE, file))
      .filter((file) => file !== 'redaction/secrets.ts' && !SECRET_SITES_PENDING.includes(file))
    assert.deepEqual(offenders, [])
  })
})
