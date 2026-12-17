'use strict'

// The kind a Node package's test file names in its suffix. See TESTING.md, "Kinds of test".

const { intakeKind } = require('./intake-kind.cjs')

// Most specific first. `contract` is a kind in `contracts` only: the intake server uses the word
// for a behaviour, so its kinds come from `intakeKind`.
const SUFFIX_KINDS = ['functional', 'integration', 'policy', 'contract']

// Every suffix that names a kind or a tier outside the intake server. A unit file names none.
const NAMED_SUFFIXES = [...SUFFIX_KINDS, 'deep', 'functional.serial']

// Directory names the retired layouts used. A test under `tests/` sits in an area, not in one of these.
const RETIRED_DIRECTORIES = new Set([
  'unit',
  'policy',
  'contract',
  'integration',
  'functional',
  'system',
  'local',
  'pg',
  'process',
  'serial',
])

/** The kind a file outside the intake server names. A deep test is a slow contract test. */
function suffixKind(file) {
  if (file.endsWith('.functional.serial.test.ts')) {
    return 'serial'
  }
  if (file.endsWith('.deep.test.ts')) {
    return 'contract'
  }
  return SUFFIX_KINDS.find((kind) => file.endsWith(`.${kind}.test.ts`)) ?? 'unit'
}

/** The kind of a package-relative test file: `unit` unless its suffix names another. */
function testKind(packageName, file) {
  return packageName === 'intake-server' ? intakeKind(file) : suffixKind(file)
}

/**
 * Whether a package-relative test file sits where the layout puts tests: anywhere under `src`, or
 * directly in an area of `tests`.
 */
function isPlaced(file) {
  const [root, area, name, nested] = file.split('/')
  return (
    root === 'src' ||
    (root === 'tests' && Boolean(name) && !nested && !RETIRED_DIRECTORIES.has(area))
  )
}

module.exports = { NAMED_SUFFIXES, RETIRED_DIRECTORIES, isPlaced, suffixKind, testKind }
