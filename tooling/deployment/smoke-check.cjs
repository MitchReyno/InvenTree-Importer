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

const DIRECTIVE = /^#\s*shellcheck\s+shell=(\S+)/m

/**
 * The shell a script declares: the one its shebang names, or for a sourced library the one its
 * `# shellcheck shell=<name>` directive names. `null` when it declares none.
 */
function declaredShell(script) {
  const source = readFileSync(script, 'utf8')
  const firstLine = source.split('\n', 1)[0]
  if (firstLine.startsWith('#!')) {
    return firstLine.includes('bash') ? 'bash' : 'sh'
  }
  const directive = DIRECTIVE.exec(source)
  if (!directive) {
    return null
  }
  return directive[1] === 'bash' ? 'bash' : 'sh'
}

function checkScripts(directory) {
  const failures = []
  const scripts = smokeScripts(directory)
  for (const script of scripts) {
    const name = relative(directory, script)
    const shell = declaredShell(script)
    if (!shell) {
      failures.push(
        `${name}: declares no shell; add a shebang, or for a sourced library a \`# shellcheck shell=<name>\` line`,
      )
      continue
    }
    const check = spawnSync(shell, ['-n', script], { encoding: 'utf8' })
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
