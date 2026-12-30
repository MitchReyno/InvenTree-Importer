import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { assert, describe, test } from 'vitest'

const SOURCE = join(import.meta.dirname, '..')
/** The root handler, which answers what the modules leave to it. */
const ROOT = 'api/server.ts'

describe('refusal handlers', () => {
  test('every route module has one handler, built with `answerRefusals`', () => {
    const handling = readdirSync(SOURCE, { withFileTypes: true, recursive: true })
      .filter((entry) => entry.isFile() && /(?<!\.test)\.ts$/.test(entry.name))
      .map((entry) => join(entry.parentPath, entry.name))
      .map((file) => ({ file: relative(SOURCE, file), text: readFileSync(file, 'utf8') }))
      .filter(({ file, text }) => file !== ROOT && text.includes('.setErrorHandler('))

    assert.isAtLeast(handling.length, 10)
    const own = handling.filter(
      ({ text }) =>
        !text.includes('answerRefusals({') || text.split('.setErrorHandler(').length > 2,
    )
    assert.deepEqual(
      own.map(({ file }) => file),
      [],
    )
  })
  test('no route module recognises an error by its message', () => {
    const routes = readdirSync(SOURCE, { withFileTypes: true, recursive: true })
      .filter((entry) => entry.isFile() && /(^|-)routes\.ts$/.test(entry.name))
      .map((entry) => join(entry.parentPath, entry.name))

    assert.isAtLeast(routes.length, 10)
    assert.deepEqual(
      routes.filter((file) => /\.message\b/.test(readFileSync(file, 'utf8'))),
      [],
    )
  })
})
