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

/** The shell a script names in its shebang; `sh` when it names none. */
function shellFor(script) {
  const firstLine = readFileSync(script, 'utf8').split('\n', 1)[0]
  return firstLine.startsWith('#!') && firstLine.includes('bash') ? 'bash' : 'sh'
}

function checkScripts(directory) {
  const failures = []
  const scripts = smokeScripts(directory)
  for (const script of scripts) {
    const check = spawnSync(shellFor(script), ['-n', script], { encoding: 'utf8' })
    if (check.status !== 0) {
      failures.push(`${relative(directory, script)}: ${check.stderr.trim()}`)
    }
  }
  return { scripts, failures }
}

module.exports = { checkScripts, shellFor }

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
