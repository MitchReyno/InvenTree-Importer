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

/**
 * The shells a script runs in: the one its shebang names. A file with no shebang is a library
 * that other scripts source, so it runs in each of theirs; `sh` when none of `scripts` sources it.
 */
function shellsFor(script, scripts = []) {
  const own = shebangShell(script)
  if (own) {
    return [own]
  }
  const name = basename(script).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const sources = new RegExp(`^\\s*(?:source|\\.)\\s+\\S*${name}\\b`, 'm')
  const callers = scripts
    .filter((other) => other !== script && sources.test(readFileSync(other, 'utf8')))
    .map((other) => shebangShell(other) ?? 'sh')
  return callers.length === 0 ? ['sh'] : [...new Set(callers)].sort()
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
  return { scripts, failures }
}

module.exports = { checkScripts, shellsFor, smokeScripts }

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
