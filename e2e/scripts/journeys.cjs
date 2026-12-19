'use strict'

const { spawn } = require('node:child_process')
const { existsSync, mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { Client } = require('pg')

// Runs `playwright test` with this script's arguments, then fails the run unless the fixture
// stopped cleanly and exited: Playwright exits 0 whatever its web server's shutdown does, and
// kills a server that outlives its shutdown timeout. See e2e/README.md.
//
// A second interrupt while Playwright is stopping the fixture can make it SIGKILL the fixture
// before the database drop. This launcher records the databases and roles the fixture creates
// and drops any that remain after Playwright exits.

const DATABASE_NAME = /^intake_test_[0-9a-f]{32}$/
const ROLE_NAME = /^intake_[0-9a-f]{32}$/

const cli = require.resolve('@playwright/test/cli')
const scratch = mkdtempSync(join(tmpdir(), 'e2e-journeys-'))
const report = join(scratch, 'fixture-stop')
const databaseLog = process.env.INTAKE_TEST_DATABASE_LOG ?? join(scratch, 'databases')
const playwright = spawn(process.execPath, [cli, 'test', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, E2E_STOP_REPORT: report, INTAKE_TEST_DATABASE_LOG: databaseLog },
})
// Playwright ignores a second SIGINT within a second, so one the terminal also sent it is harmless.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => playwright.kill(signal))
}

playwright.on('exit', (code, signal) => {
  void finish(code, signal)
})

async function finish(code, signal) {
  const stop = existsSync(report)
    ? readFileSync(report, 'utf8').trim().split('\n').at(-1)
    : undefined
  let leftoverProblem
  try {
    leftoverProblem = await dropLeftovers(databaseLog, stop === 'started')
  } catch (error) {
    leftoverProblem = error instanceof Error ? error.message : String(error)
  }
  if (leftoverProblem) {
    console.error(`e2e journeys: leftover fixture data was not dropped (${leftoverProblem})`)
    process.exit(1)
  }
  rmSync(scratch, { recursive: true, force: true })
  if (signal || code !== 0) {
    process.exit(code ?? 1)
  }
  // No report: no journey ran, so the fixture never started (as for `--list`).
  if (stop !== undefined && stop !== 'exited 0') {
    console.error(
      `e2e journeys: the fixture did not stop cleanly (${ending(stop)}); see its [WebServer] output above`,
    )
    process.exit(1)
  }
  process.exit(0)
}

async function dropLeftovers(logPath, allocationsMayStillCommit) {
  if (!existsSync(logPath) || !process.env.INTAKE_TEST_ADMIN_URL) {
    return undefined
  }
  const lines = readFileSync(logPath, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const databases = lines.filter((line) => DATABASE_NAME.test(line))
  const roles = lines
    .filter((line) => line.startsWith('role '))
    .map((line) => line.slice('role '.length))
    .filter((name) => ROLE_NAME.test(name))
  if (databases.length === 0 && roles.length === 0) {
    return undefined
  }
  const client = new Client({
    connectionString: ownedAdminUrl(),
    connectionTimeoutMillis: 60_000,
    statement_timeout: 120_000,
    query_timeout: 130_000,
  })
  await client.connect()
  try {
    if (allocationsMayStillCommit) {
      await waitForLoggedAllocations(client, databases, roles)
    }
    for (const name of databases) {
      await dropDatabase(client, name)
    }
    for (const name of roles) {
      await dropRole(client, name)
    }
  } finally {
    await client.end()
  }
  return undefined
}

async function waitForLoggedAllocations(client, databases, roles) {
  // CREATE DATABASE can finish after the fixture is killed; an absent name is not yet gone.
  // The fixture's admin statements are bounded at 120s, with a 130s client query timeout.
  const deadline = Date.now() + 130_000
  while (Date.now() < deadline) {
    let pending = false
    for (const name of databases) {
      const found = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])
      if (!found.rowCount) {
        pending = true
      }
    }
    for (const name of roles) {
      const found = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name])
      if (!found.rowCount) {
        pending = true
      }
    }
    if (!pending) {
      return
    }
    await delay(200)
  }
}

async function dropDatabase(client, name) {
  // Detached children can still reconnect while they drain after the fixture is killed.
  const deadline = Date.now() + 15_000
  while (true) {
    const found = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])
    if (!found.rowCount) {
      return
    }
    await client.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
      [name],
    )
    try {
      await client.query(`DROP DATABASE ${quoteIdent(name)}`)
      return
    } catch (error) {
      if (Date.now() >= deadline) {
        throw error
      }
      await delay(200)
    }
  }
}

async function dropRole(client, name) {
  const deadline = Date.now() + 15_000
  while (true) {
    const found = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name])
    if (!found.rowCount) {
      return
    }
    try {
      await client.query(`DROP ROLE ${quoteIdent(name)}`)
      return
    } catch (error) {
      if (Date.now() >= deadline) {
        throw error
      }
      await delay(200)
    }
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function ownedAdminUrl() {
  const url = process.env.INTAKE_TEST_ADMIN_URL
  if (!url || process.env.INTAKE_TEST_ALLOW_CREATE_DATABASE !== 'owned-sandbox') {
    throw new Error('explicit_owned_test_database_required')
  }
  const parsed = new URL(url)
  const postgresScheme = ['postgres:', 'postgresql:'].includes(parsed.protocol)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
  if (!postgresScheme || !loopback || parsed.search !== '' || parsed.pathname !== '/postgres') {
    throw new Error('test_database_must_be_local_admin')
  }
  return parsed.toString()
}

function quoteIdent(name) {
  return `"${name.replaceAll('"', '""')}"`
}

function ending(last) {
  if (last === 'started') {
    return 'it never finished stopping'
  }
  if (last.startsWith('stopped')) {
    return `it was killed after it ${last}`
  }
  return `it ${last}`
}
