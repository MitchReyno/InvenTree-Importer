'use strict'

const assert = require('node:assert/strict')
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const test = require('node:test')

const { checkScripts, declaredShell } = require('../deployment/smoke-check.cjs')

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'smoke-check-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

test('every deployment smoke script declares its shell and parses', () => {
  const { scripts, failures } = checkScripts(join(__dirname, '../deployment/tests'))
  assert.ok(scripts.length >= 10, `found ${scripts.length} scripts`)
  assert.deepEqual(failures, [])
})

test('a script that does not parse is reported, with the shell its shebang names', (t) => {
  const directory = scratch(t)
  writeFileSync(join(directory, 'broken.sh'), '#!/bin/sh\nif true; then\n')
  writeFileSync(join(directory, 'arrays.sh'), '#!/bin/bash\nvalues=(a b)\necho "${values[0]}"\n')
  assert.deepEqual(declaredShell(join(directory, 'arrays.sh')), { shell: 'bash', options: [] })
  const { failures } = checkScripts(directory)
  assert.equal(failures.length, 1)
  assert.match(failures[0], /^broken\.sh \(sh\): /)
})

// Asserted on the shell chosen, not on a parse failure, because macOS's `sh` is bash and would
// hide the error.
test('a sourced library is parsed with the shell its directive names', (t) => {
  const directory = scratch(t)
  const library = join(directory, 'library.sh')
  writeFileSync(
    library,
    '# A shared helper.\n# shellcheck shell=bash\nfor ((i = 0; i < 2; i++)); do :; done\n',
  )
  assert.deepEqual(declaredShell(library), { shell: 'bash', options: [] })
  assert.deepEqual(checkScripts(directory).failures, [])
})

test('a library that declares no shell fails the check', (t) => {
  const directory = scratch(t)
  writeFileSync(join(directory, 'library.sh'), 'echo shared\n')
  const { failures } = checkScripts(directory)
  assert.equal(failures.length, 1)
  assert.match(failures[0], /^library\.sh: it declares no shell/)
})

test('a shell is read exactly: env shebangs pass, unknown names and late directives fail', (t) => {
  const directory = scratch(t)
  const write = (name, source) => {
    writeFileSync(join(directory, name), source)
    return join(directory, name)
  }
  assert.deepEqual(declaredShell(write('env.sh', '#!/usr/bin/env bash\n')), {
    shell: 'bash',
    options: [],
  })
  assert.deepEqual(declaredShell(write('typo.sh', '# shellcheck shell=bashh\necho\n')), {
    problem: 'it declares `bashh`',
  })
  assert.deepEqual(declaredShell(write('zsh.sh', '#!/bin/zsh\n')), {
    problem: 'its shebang runs `zsh`',
  })
  const heredoc = write('heredoc.sh', 'cat <<EOF\n# shellcheck shell=bash\nEOF\n')
  assert.deepEqual(declaredShell(heredoc), { problem: 'it declares no shell' })
})

test('a shebang option that changes the syntax is kept for the parse', (t) => {
  const directory = scratch(t)
  writeFileSync(
    join(directory, 'extglob.sh'),
    '#!/usr/bin/env -S bash -O extglob\ncase x in\n  @(x|y)) : ;;\nesac\n',
  )
  assert.deepEqual(declaredShell(join(directory, 'extglob.sh')), {
    shell: 'bash',
    options: ['-O', 'extglob'],
  })
  assert.deepEqual(checkScripts(directory).failures, [])
})

test('only syntax options from a shebang reach the parse, which always reads the file', (t) => {
  const directory = scratch(t)
  const write = (name, source) => {
    writeFileSync(join(directory, name), source)
    return join(directory, name)
  }
  const extglob = 'case x in\n  @(x|y)) : ;;\nesac\n'
  assert.deepEqual(
    declaredShell(write('quoted.sh', `#!/usr/bin/env -S bash -O 'extglob'\n${extglob}`)),
    {
      shell: 'bash',
      options: ['-O', 'extglob'],
    },
  )
  write('terminator.sh', '#!/bin/bash --\necho fine\n')
  write('stdin.sh', '#!/bin/bash -s\nif true; then\n')
  const { failures } = checkScripts(directory)
  assert.equal(failures.length, 1, failures.join('\n'))
  assert.match(failures[0], /^stdin\.sh \(bash\): /)
})
