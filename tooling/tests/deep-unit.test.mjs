// Which test files a deep run repeats: `tooling/test-placement/deep-unit.cjs`.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const {
  missingHarnesses,
  profileTests,
  trackedProfileTests,
} = require('../test-placement/deep-unit.cjs')

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (file) => readFileSync(`${root}/${file}`, 'utf8')

const KIT = "'@invimport/test-kit'"
const INDEX = 'test-kit/src/index.ts'
const KIT_FILES = {
  'test-kit/src/profile.ts': { text: '' },
  'test-kit/src/sequence.ts': { text: '', imports: ['test-kit/src/profile.ts'] },
  'test-kit/src/helpers.ts': { text: '' },
  [INDEX]: {
    text: `
      export { deferred } from './helpers.ts'
      export {
        runs,
        selectedProfile as profile,
        type Harness,
      } from './profile.ts'
    `,
    imports: ['test-kit/src/helpers.ts', 'test-kit/src/profile.ts'],
  },
}

/** The files `profileTests` finds among the test kit and some others, given as text and imports. */
function found(others) {
  const files = { ...KIT_FILES, ...others }
  const importersOf = new Map()
  for (const [file, { imports = [] }] of Object.entries(files)) {
    for (const target of imports) {
      importersOf.set(target, [...(importersOf.get(target) ?? []), file])
    }
  }
  return profileTests({ importersOf }, (file) => files[file].text)
}

test('a file that takes a profile name from the test kit is found, in every form of import', () => {
  const forms = {
    'named.test.ts': `import { deferred, runs } from ${KIT}`,
    'renamed.test.ts': `import { runs as count } from ${KIT}`,
    'lines.test.tsx': `import {\n  deferred,\n  profile,\n} from ${KIT}`,
    'noted.test.ts': `import { /* counts, and */ runs } from ${KIT}`,
    'noted-line.test.ts': `import {\n  deferred, // waits, then\n  runs,\n} from ${KIT}`,
    'script.test.mjs': `import { runs } from ${KIT}`,
    'namespace.test.ts': `import * as kit from ${KIT}`,
    'dynamic.test.ts': `const { runs } = await import(${KIT})`,
    'second.test.ts': `import { deferred } from ${KIT}\nimport { runs } from ${KIT}`,
  }
  const files = Object.entries(forms).map(([file, text]) => [file, { text, imports: [INDEX] }])
  assert.deepEqual(found(Object.fromEntries(files)), Object.keys(forms).sort())
})

test('a file that takes only other helpers is left out, whatever words it uses', () => {
  const text = `import { deferred } from ${KIT}\n// runs the profile\nconst runs = 3`
  assert.deepEqual(found({ 'other.test.ts': { text, imports: [INDEX] } }), [])
})

test('the profile is followed through support files, and only test files are listed', () => {
  assert.deepEqual(
    found({
      'support/counts.ts': { text: `export { runs } from ${KIT}`, imports: [INDEX] },
      'support/world.ts': { text: '', imports: ['support/counts.ts'] },
      'far.test.ts': { text: '', imports: ['support/world.ts'] },
      'search.test.ts': { text: '', imports: ['test-kit/src/sequence.ts'] },
      'plain.test.ts': { text: '', imports: ['support/plain.ts'] },
      'support/plain.ts': { text: '' },
    }),
    ['far.test.ts', 'search.test.ts'],
  )
})

test('an index with no profile name to look for fails rather than finding nothing', () => {
  const index = { text: "export * from './profile.ts'", imports: ['test-kit/src/profile.ts'] }
  assert.throws(() => found({ [INDEX]: index }), /deep_unit_no_names/)
})

// A second way to find them, by the names the harnesses are registered under.
test('every test file that names a registered harness is in the list', () => {
  const counts = read('test-kit/src/profile.ts').match(/CI_COUNTS = \{([^}]*)\}/)[1]
  const harnesses = [...counts.matchAll(/'([\w-]+\/[\w-]+)':/g)].map(([, name]) => name)
  assert.ok(harnesses.length > 50)
  const named = execFileSync(
    'git',
    ['grep', '-lF', ...harnesses.flatMap((name) => ['-e', `'${name}'`]), '--', '*.test.*'],
    { cwd: root, encoding: 'utf8' },
  )
    .split('\n')
    .filter(Boolean)
  const listed = new Set(trackedProfileTests())
  assert.ok(named.length > 50)
  assert.deepEqual(
    named.filter((file) => !listed.has(file)),
    [],
  )
})

// The list follows imports, so a file that read the variable itself would not be found.
test('every file that reads the profile from the environment is in the list too', () => {
  const readers = execFileSync(
    'git',
    ['grep', '-lE', String.raw`env(\.|\[.)TEST_PROFILE`, '--', '*/src/*.ts*', '*/tests/*.ts*'],
    { cwd: root, encoding: 'utf8' },
  )
  const known = new Set(['test-kit/src/profile.ts', ...trackedProfileTests()])
  assert.deepEqual(
    readers.split('\n').filter((file) => file && !known.has(file)),
    [],
  )
})

test('a harness variant missing from the deep log is named once', () => {
  const line = (harness, variant) => ({ harness, variant })
  const usual = [line('a/x', 'one'), line('a/x', 'two'), line('a/x', 'two'), line('b/y', 'one')]
  assert.deepEqual(missingHarnesses(usual, [line('a/x', 'one'), line('b/y', 'one')]), ['a/x (two)'])
  assert.deepEqual(missingHarnesses(usual, [...usual].reverse()), [])
})
