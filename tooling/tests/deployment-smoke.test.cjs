'use strict'

const assert = require('node:assert/strict')
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const test = require('node:test')

const { checkScripts, shellsFor, smokeScripts } = require('../deployment/smoke-check.cjs')

test('every deployment smoke script parses', () => {
  const { scripts, failures } = checkScripts(join(__dirname, '../deployment/tests'))
  assert.ok(scripts.length >= 10, `found ${scripts.length} scripts`)
  assert.deepEqual(failures, [])
})

test('a script that does not parse is reported, with the shell its shebang names', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'smoke-check-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(join(directory, 'broken.sh'), '#!/bin/sh\nif true; then\n')
  writeFileSync(join(directory, 'arrays.sh'), '#!/bin/bash\nvalues=(a b)\necho "${values[0]}"\n')
  assert.deepEqual(shellsFor(join(directory, 'arrays.sh')), ['bash'])
  const { failures } = checkScripts(directory)
  assert.equal(failures.length, 1)
  assert.match(failures[0], /^broken\.sh \(sh\): /)
})

// A library with no shebang runs in the shell of the scripts that source it. Asserted on the
// shell chosen, not on a parse failure, because macOS's `sh` is bash and would hide the error.
test('a sourced library is parsed with the shell of the scripts that source it', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'smoke-check-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(join(directory, 'library.sh'), 'for ((i = 0; i < 2; i++)); do :; done\n')
  writeFileSync(join(directory, 'main.sh'), '#!/bin/bash\nsource "$root/library.sh"\n')
  writeFileSync(join(directory, 'lone.sh'), 'echo alone\n')
  const scripts = ['library.sh', 'main.sh', 'lone.sh'].map((name) => join(directory, name))
  assert.deepEqual(shellsFor(scripts[0], scripts), ['bash'])
  assert.deepEqual(shellsFor(scripts[2], scripts), ['sh'])
})

test("the repository's sourced dispatch library is parsed as bash", () => {
  const tests = join(__dirname, '../deployment/tests')
  const scripts = smokeScripts(tests)
  assert.deepEqual(shellsFor(join(tests, 'dispatch/witness.sh'), scripts), ['bash'])
})

test('a library sourced from bash and sh scripts is parsed with both', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'smoke-check-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(join(directory, 'library.sh'), 'echo shared\n')
  writeFileSync(join(directory, 'a.sh'), '#!/bin/bash\nsource "$root/library.sh"\n')
  writeFileSync(join(directory, 'b.sh'), '#!/bin/sh\n. "$root/library.sh"\n')
  const scripts = ['library.sh', 'a.sh', 'b.sh'].map((name) => join(directory, name))
  assert.deepEqual(shellsFor(scripts[0], scripts), ['bash', 'sh'])
})

test("a library sourced through another library gets its entry point's shell", (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'smoke-check-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(join(directory, 'inner.sh'), 'source "$root/middle.sh"\n')
  writeFileSync(join(directory, 'middle.sh'), 'source "$root/inner.sh"\n')
  writeFileSync(join(directory, 'main.sh'), '#!/bin/bash\nsource "$root/middle.sh"\n')
  const scripts = ['inner.sh', 'middle.sh', 'main.sh'].map((name) => join(directory, name))
  assert.deepEqual(shellsFor(scripts[0], scripts), ['bash'])
  assert.deepEqual(shellsFor(scripts[1], scripts), ['bash'])
})

test('a library failing in two shells counts as one failing script', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'smoke-check-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(join(directory, 'library.sh'), 'if true; then\n')
  writeFileSync(join(directory, 'a.sh'), '#!/bin/bash\nsource "$root/library.sh"\n')
  writeFileSync(join(directory, 'b.sh'), '#!/bin/sh\n. "$root/library.sh"\n')
  const { failures, failing } = checkScripts(directory)
  assert.equal(failures.length, 2)
  assert.deepEqual([...failing], ['library.sh'])
})
