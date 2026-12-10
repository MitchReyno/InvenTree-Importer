'use strict'

// `pnpm test:deployment:smoke`: syntax-checks the deployment smoke scripts, which are manual VM
// and Docker qualification and run in no CI job. Running them needs a paired VM or Docker
// Compose; see this directory's README, "Manual smoke scripts".
//
// Usage: node tooling/deployment/smoke-check.cjs [tests directory]

const { spawnSync } = require('node:child_process')
const { existsSync, readdirSync, readFileSync } = require('node:fs')
const { basename, join, relative } = require('node:path')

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

function shebangShell(script) {
  const firstLine = readFileSync(script, 'utf8').split('\n', 1)[0]
  if (!firstLine.startsWith('#!')) {
    return null
  }
  return firstLine.includes('bash') ? 'bash' : 'sh'
}

function sourcedBy(script, scripts) {
  const name = basename(script).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const sources = new RegExp(`^\\s*(?:source|\\.)\\s+\\S*${name}\\b`, 'm')
  return scripts.filter((other) => other !== script && sources.test(readFileSync(other, 'utf8')))
}

/**
 * The shells a script runs in: the one its shebang names. A file with no shebang is a library
 * that other scripts source, so it runs in each shell that reaches it through the chain of
 * sourcing scripts; `sh` when no script with a shebang reaches it.
 */
function shellsFor(script, scripts = []) {
  const shells = new Map(scripts.map((file) => [file, new Set()]))
  shells.set(script, shells.get(script) ?? new Set())
  const callers = new Map([...shells.keys()].map((file) => [file, sourcedBy(file, scripts)]))
  for (const file of shells.keys()) {
    const own = shebangShell(file)
    if (own) {
      shells.get(file).add(own)
    }
  }
  let changed = true
  while (changed) {
    changed = false
    for (const [file, reached] of shells) {
      if (shebangShell(file)) {
        continue
      }
      for (const caller of callers.get(file)) {
        for (const shell of shells.get(caller) ?? []) {
          if (!reached.has(shell)) {
            reached.add(shell)
            changed = true
          }
        }
      }
    }
  }
  const found = [...shells.get(script)].sort()
  return found.length === 0 ? ['sh'] : found
}

function checkScripts(directory) {
  const failures = []
  const scripts = smokeScripts(directory)
  for (const script of scripts) {
    for (const shell of shellsFor(script, scripts)) {
      const check = spawnSync(shell, ['-n', script], { encoding: 'utf8' })
      if (check.status !== 0) {
        failures.push(`${relative(directory, script)} (${shell}): ${check.stderr.trim()}`)
      }
    }
  }
  return { scripts, failures, failing: new Set(failures.map((failure) => failure.split(' (')[0])) }
}

module.exports = { checkScripts, shellsFor, smokeScripts }

if (require.main === module) {
  const directory = process.argv[2] ?? TESTS
  if (!existsSync(directory)) {
    console.error(`no such directory: ${directory}`)
    process.exitCode = 2
  } else {
    const { scripts, failures, failing } = checkScripts(directory)
    for (const failure of failures) {
      console.error(failure)
    }
    console.log(
      `${scripts.length - failing.size} of ${scripts.length} smoke scripts parse. They are manual qualification: see tooling/deployment/README.md, "Manual smoke scripts".`,
    )
    if (failures.length > 0) {
      process.exitCode = 1
    }
  }
}
