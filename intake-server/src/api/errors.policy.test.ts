import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { assert, describe, test } from 'vitest'

const SOURCE = join(import.meta.dirname, '..')
/** The root handler, which answers what the modules leave to it. */
const ROOT = 'api/server.ts'

const sources = () =>
  readdirSync(SOURCE, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /(?<!\.test)\.ts$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .map((file) => ({ file: relative(SOURCE, file), text: readFileSync(file, 'utf8') }))

/** Every code that names damaged data. A new one is added here, and thrown with `failDamaged`. */
const DAMAGE_CODES = [
  'native_source_binding_invalid',
  'noncanonical_retained_input',
  'original_source_authority_missing',
  'processing_input_page_corrupt',
  'processing_input_page_missing',
  'processing_media_binding_invalid',
  'retained_message_binding_invalid',
  'retained_preparation_corrupt',
  'retained_proposal_binding_invalid',
  'retained_question_binding_invalid',
  'retained_question_figure_missing',
  'run_authority_missing',
]

describe('refusal handlers', () => {
  test('every route module has one handler, built with `answerRefusals`', () => {
    const handling = sources().filter(
      ({ file, text }) => file !== ROOT && text.includes('.setErrorHandler('),
    )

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

  test('a code that names damaged data is never thrown as an ordinary refusal', () => {
    const code = `\\(\\s*(?:\\d+,\\s*)?'(\\w+)'`
    const codes = (text: string, thrower: string) =>
      [...text.matchAll(new RegExp(thrower + code, 'g'))].map((match) => match[1]!)
    const all = sources()
    const damaged = new Set(
      all.flatMap(({ text }) => codes(text, '\\b(?:failDamaged|new StoredDataDamaged)')),
    )

    assert.sameMembers([...damaged], DAMAGE_CODES)
    const ordinary = all.flatMap(({ file, text }) =>
      codes(text, '\\b(?:fail|new \\w*(?:Refusal|Error))')
        .filter((name) => damaged.has(name))
        .map((name) => `${file}: ${name}`),
    )
    assert.deepEqual(ordinary, [])
  })
})
