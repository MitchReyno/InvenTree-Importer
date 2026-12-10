'use strict'

// `pnpm test:deployment:smoke`: syntax-checks the deployment smoke scripts, which are manual VM
// and Docker qualification and run in no CI job. Running them needs a paired VM or Docker
// Compose; see this directory's README, "Manual smoke scripts".
//
// Usage: node tooling/deployment/smoke-check.cjs [tests directory]

const { spawnSync } = require('node:child_process')
const { existsSync, readdirSync, readFileSync } = require('node:fs')
const { join, relative } = require('node:path')

const TESTS = join(__dirname, 'tests')

function smokeScripts(directory) {
  const scripts = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      scripts.push(...smokeScripts(path))
    } else if (entry.name.endsWith('.sh')) {
      scripts.push(path)
    }
  }
  return scripts.sort()
}

const SHELLS = new Set(['bash', 'sh'])
const DIRECTIVE = /^#\s*shellcheck\s+shell=(\S+)\s*$/

/**
 * The interpreter a shebang runs, and the options in it that change what parses: `-O name` and
 * `-o name`, such as `#!/usr/bin/env -S bash -O extglob`. Other options are left out, so none can
 * stop the checker parsing the file (`--`, `-s`).
 */
function shebangCommand(line) {
  const [program, ...rest] = line
    .slice(2)
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/^(['"])(.*)\1$/, '$2'))
  const words = program.split('/').at(-1) === 'env' ? rest : [program, ...rest]
  const start = words.findIndex((word) => !word.startsWith('-'))
  if (start < 0) {
    return { name: '', options: [] }
  }
  const after = words.slice(start + 1)
  const options = []
  for (let index = 0; index < after.length; index += 1) {
    if (/^[-+][Oo]$/.test(after[index]) && /^\w+$/.test(after[index + 1] ?? '')) {
      options.push(after[index], after[index + 1])
      index += 1
    }
  }
  return { name: words[start].split('/').at(-1), options }
}

/**
 * The shell a script declares: the one its shebang names, or for a sourced library the one a
 * `# shellcheck shell=<name>` directive in its leading comment block names. `{ shell }` when it
 * declares `bash` or `sh`, `{ problem }` when it declares none or another.
 */
function declaredShell(script) {
  const lines = readFileSync(script, 'utf8').split('\n')
  if (lines[0].startsWith('#!')) {
    const { name, options } = shebangCommand(lines[0])
    return SHELLS.has(name) ? { shell: name, options } : { problem: `its shebang runs \`${name}\`` }
  }
  for (const line of lines) {
    if (!line.startsWith('#')) {
      break
    }
    const directive = DIRECTIVE.exec(line)
    if (directive) {
      return SHELLS.has(directive[1])
        ? { shell: directive[1], options: [] }
        : { problem: `it declares \`${directive[1]}\`` }
    }
  }
  return { problem: 'it declares no shell' }
}

function checkScripts(directory) {
  const failures = []
  const scripts = smokeScripts(directory)
  for (const script of scripts) {
    const name = relative(directory, script)
    const { shell, options, problem } = declaredShell(script)
    if (problem) {
      failures.push(
        `${name}: ${problem}; use a bash or sh shebang, or for a sourced library a leading \`# shellcheck shell=bash\` (or \`sh\`) line`,
      )
      continue
    }
    // The shebang's own options, such as `-O extglob`, can change what parses.
    const check = spawnSync(shell, [...options, '-n', '--', script], { encoding: 'utf8' })
    if (check.status !== 0) {
      failures.push(`${name} (${shell}): ${check.stderr.trim()}`)
    }
  }
  return { scripts, failures }
}

module.exports = { checkScripts, declaredShell, smokeScripts }

if (require.main === module) {
  const directory = process.argv[2] ?? TESTS
  if (!existsSync(directory)) {
    console.error(`no such directory: ${directory}`)
    process.exitCode = 2
  } else {
    const { scripts, failures } = checkScripts(directory)
    for (const failure of failures) {
      console.error(failure)
    }
    console.log(
      `${scripts.length - failures.length} of ${scripts.length} smoke scripts parse. They are manual qualification: see tooling/deployment/README.md, "Manual smoke scripts".`,
    )
    if (failures.length > 0) {
      process.exitCode = 1
    }
  }
}
