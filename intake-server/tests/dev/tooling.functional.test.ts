import { assert, test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  copyFileSync,
  chmodSync,
  rmSync,
  statSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

import { DOCKER_NOT_RUNNING_STATUS } from '#/dev/docker-cli.ts'
import { FIXTURES, PACKAGE_ROOT } from '#test/support/paths.ts'

describe('tooling', () => {
  const owned = { 'bench-intake.owner': 'inventree-dev' }
  const legacy = {
    Names: 'bench-intake-dev-pg',
    Image: 'postgres:17',
    Status: 'Up 4 days',
    Ports: '127.0.0.1:55432->5432/tcp',
  }
  const serverState = {
    version: 1,
    server_id: 'd'.repeat(32),
    admin: 'a'.repeat(48),
    migrator: 'b'.repeat(48),
    app: 'c'.repeat(48),
  }

  function ownedInspect(overrides: Record<string, unknown> = {}) {
    return {
      Config: {
        Labels: owned,
        Image: 'postgres:17',
        Cmd: ['postgres', '-c', 'max_connections=120', '-c', 'shared_buffers=64MB'],
      },
      HostConfig: {
        PortBindings: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '55433' }] },
        Memory: 536870912,
        NanoCpus: 1000000000,
        PidsLimit: 256,
        RestartPolicy: { Name: 'no' },
        ...overrides,
      },
      Mounts: [
        { Type: 'volume', Name: 'bench-inventree-dev-db', Destination: '/var/lib/postgresql/data' },
      ],
    }
  }

  function harness() {
    const root = mkdtempSync(resolve(tmpdir(), 'intake-tooling-'))
    const directory = resolve(root, 'private')
    mkdirSync(directory, { mode: 0o700 })
    const fakeDocker = resolve(root, 'docker.ts')
    const calls = resolve(root, 'calls.jsonl')
    const scenarioFile = resolve(root, 'scenario.json')
    copyFileSync(join(FIXTURES, 'docker.ts'), fakeDocker)
    chmodSync(fakeDocker, 0o700)
    const legacyState = JSON.stringify({ admin: 'e'.repeat(48), migrator: 'f'.repeat(48) })
    writeFileSync(resolve(directory, 'postgres.json'), legacyState, { mode: 0o600 })
    const invoke = (
      scenario: Record<string, unknown>,
      {
        action = 'start',
        rest = [] as readonly string[],
        env = { INTAKE_DEV_STATE: directory } as Record<string, string>,
      } = {},
    ) => {
      writeFileSync(scenarioFile, JSON.stringify(scenario))
      writeFileSync(calls, '')
      const script = join(PACKAGE_ROOT, 'scripts/dev-services.cjs')
      return spawnSync(process.execPath, [script, action, ...rest], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          DOCKER_BIN: fakeDocker,
          INTAKE_ENV_FILE: '',
          INTAKE_FIXTURE_CALLS: calls,
          INTAKE_FIXTURE_SCENARIO: scenarioFile,
          ...env,
        },
        timeout: 20000,
      })
    }
    const recorded = () =>
      readFileSync(calls, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[])
    const readOnly = () =>
      recorded().every(
        (call) =>
          ['ps', 'info', 'inspect', 'volume'].includes(call[0]) ||
          (call[0] === 'compose' && call.includes('ls')),
      )
    return { root, directory, invoke, recorded, readOnly, legacyState }
  }

  test('a first start creates private server state and starts only the shared inventree-db service', () => {
    const h = harness()
    try {
      const result = h.invoke({ containers: [legacy], volumes: [] })
      const compose = h.recorded().filter((call) => call[0] === 'compose' && call.includes('up'))
      assert.strictEqual(compose.length, 1, result.stderr)
      const up = compose[0]
      assert.deepEqual(up.slice(up.indexOf('-p')), [
        '-p',
        'bench-inventree-dev',
        'up',
        '-d',
        '--no-recreate',
        '--wait',
        'inventree-db',
      ])
      assert(up[up.indexOf('-f') + 1].endsWith('tooling/inventree-dev/compose.yaml'))
      assert(
        h
          .recorded()
          .every((call) => !call.includes('run') && !call.includes('bench-intake-dev-pg')),
        'the legacy container is never created, started or inspected',
      )
      const json = resolve(h.directory, 'inventree-db.json')
      const env = resolve(h.directory, 'inventree-db.env')
      assert.strictEqual(statSync(json).mode & 0o777, 0o600)
      assert.strictEqual(statSync(env).mode & 0o777, 0o600)
      const created = JSON.parse(readFileSync(json, 'utf8'))
      assert.match(created.server_id, /^[a-f0-9]{32}$/)
      assert.strictEqual(readFileSync(env, 'utf8'), `POSTGRES_PASSWORD=${created.admin}\n`)
      assert.strictEqual(readFileSync(resolve(h.directory, 'postgres.json'), 'utf8'), h.legacyState)
      for (const secret of [created.admin, created.migrator, created.app]) {
        assert(!JSON.stringify(h.recorded()).includes(secret), 'no secret in docker argv')
        assert(!(result.stdout + result.stderr).includes(secret), 'no secret in output')
      }
    } finally {
      rmSync(h.root, { recursive: true })
    }
  })

  test('a second checkout starts the existing owned server without recreating it', () => {
    const h = harness()
    try {
      writeFileSync(resolve(h.directory, 'inventree-db.json'), JSON.stringify(serverState), {
        mode: 0o600,
      })
      h.invoke({
        containers: [
          legacy,
          {
            Names: 'bench-inventree-dev-db',
            Image: 'postgres:17',
            Status: 'Exited (0)',
            Ports: '',
          },
        ],
        volumes: [{ Name: 'bench-inventree-dev-db', Labels: 'bench-intake.owner=inventree-dev' }],
        inspect: { 'bench-inventree-dev-db': ownedInspect() },
      })
      const up = h.recorded().filter((call) => call[0] === 'compose' && call.includes('up'))
      assert.strictEqual(up.length, 1)
      assert(up[0].includes('--no-recreate'))
      assert(!h.recorded().some((call) => call.includes('--force-recreate') || call.includes('rm')))
      assert.strictEqual(
        readFileSync(resolve(h.directory, 'inventree-db.env'), 'utf8'),
        `POSTGRES_PASSWORD=${serverState.admin}\n`,
      )
      const kept = JSON.parse(readFileSync(resolve(h.directory, 'inventree-db.json'), 'utf8'))
      assert.strictEqual(
        kept.server_id,
        serverState.server_id,
        'an existing server keeps its identity',
      )
    } finally {
      rmSync(h.root, { recursive: true })
    }
  })

  test('a stopped engine is named before any inventory or startup', () => {
    const h = harness()
    try {
      const result = h.invoke({ daemonDown: true })
      assert.strictEqual(result.status, DOCKER_NOT_RUNNING_STATUS)
      assert.strictEqual(result.stderr.trim(), 'Docker is not running. Start Docker and try again.')
      assert.deepEqual(
        h.recorded().map((call) => call[0]),
        ['info'],
      )
      assert.strictEqual(existsSync(resolve(h.directory, 'inventree-db.json')), false)
    } finally {
      rmSync(h.root, { recursive: true })
    }
  })

  test('refusals issue only read-only Docker operations and never regenerate state', () => {
    const h = harness()
    try {
      const cases: [Record<string, unknown>, RegExp, boolean][] = [
        [
          {
            volumes: [
              { Name: 'bench-inventree-dev-db', Labels: 'bench-intake.owner=inventree-dev' },
            ],
          },
          /inventree_db_state_missing_for_existing_volume/,
          false,
        ],
        [
          {
            containers: [{ Names: 'bench-inventree-dev-db', Image: 'postgres:17', Status: 'Up' }],
            inspect: { 'bench-inventree-dev-db': { ...ownedInspect(), Config: { Labels: {} } } },
          },
          /service_not_owned/,
          true,
        ],
        [{ volumes: [{ Name: 'bench-inventree-dev-db', Labels: '' }] }, /service_not_owned/, true],
        [
          {
            containers: [
              {
                Names: 'someone-else',
                Image: 'postgres:16',
                Status: 'Up',
                Ports: '127.0.0.1:55433->5432/tcp',
              },
            ],
          },
          /service_port_not_owned/,
          true,
        ],
        [
          {
            containers: [{ Names: 'bench-inventree-dev-db', Image: 'postgres:17', Status: 'Up' }],
            volumes: [
              { Name: 'bench-inventree-dev-db', Labels: 'bench-intake.owner=inventree-dev' },
            ],
            inspect: { 'bench-inventree-dev-db': ownedInspect({ PidsLimit: 128 }) },
          },
          /owned_service_allocation_changed_request_coordinator/,
          true,
        ],
      ]
      for (const [scenario, refusal, withState] of cases) {
        const json = resolve(h.directory, 'inventree-db.json')
        rmSync(json, { force: true })
        if (withState) writeFileSync(json, JSON.stringify(serverState), { mode: 0o600 })
        const result = h.invoke(scenario)
        assert.strictEqual(result.status, 1)
        assert.match(result.stderr, refusal)
        assert(h.readOnly(), `${refusal} must not mutate Docker`)
        assert.strictEqual(existsSync(json), withState, `${refusal} must not create state`)
      }
      const json = resolve(h.directory, 'inventree-db.json')
      chmodSync(json, 0o644)
      const unsafe = h.invoke({})
      assert.strictEqual(unsafe.status, 1)
      assert.match(unsafe.stderr, /invalid_owned_service_state/)
      assert(h.readOnly())
      assert.strictEqual(readFileSync(json, 'utf8'), JSON.stringify(serverState))
      assert.strictEqual(readFileSync(resolve(h.directory, 'postgres.json'), 'utf8'), h.legacyState)
    } finally {
      rmSync(h.root, { recursive: true })
    }
  })

  test('the state directory can come from the selected env file, as for pnpm dev', () => {
    const h = harness()
    try {
      const envFile = resolve(h.root, 'outside.env')
      writeFileSync(envFile, `INTAKE_DEV_STATE=${h.directory}\n`)
      h.invoke({}, { env: { INTAKE_ENV_FILE: envFile } })
      assert(existsSync(resolve(h.directory, 'inventree-db.json')))
    } finally {
      rmSync(h.root, { recursive: true })
    }
  })

  test('identity reads the server ID without Docker and never creates state', () => {
    const h = harness()
    try {
      const missing = h.invoke({}, { action: 'identity' })
      assert.strictEqual(missing.status, 1)
      assert.match(missing.stderr, /inventree_db_state_missing_run_dev_services/)
      assert.strictEqual(existsSync(resolve(h.directory, 'inventree-db.json')), false)
      writeFileSync(resolve(h.directory, 'inventree-db.json'), JSON.stringify(serverState), {
        mode: 0o600,
      })
      const found = h.invoke({}, { action: 'identity' })
      assert.strictEqual(found.status, 0, found.stderr)
      assert.strictEqual(found.stdout.trim(), serverState.server_id)
      assert.strictEqual(h.recorded().length, 0)
    } finally {
      rmSync(h.root, { recursive: true })
    }
  })

  test('a server re-created under existing state gets a new identity and keeps its secrets', () => {
    const h = harness()
    try {
      writeFileSync(resolve(h.directory, 'inventree-db.json'), JSON.stringify(serverState), {
        mode: 0o600,
      })
      h.invoke({ containers: [legacy], volumes: [] })
      const renewed = JSON.parse(readFileSync(resolve(h.directory, 'inventree-db.json'), 'utf8'))
      assert.match(renewed.server_id, /^[a-f0-9]{32}$/)
      assert.notStrictEqual(renewed.server_id, serverState.server_id)
      assert.deepEqual({ ...renewed, server_id: serverState.server_id }, serverState)
      assert.strictEqual(statSync(resolve(h.directory, 'inventree-db.json')).mode & 0o777, 0o600)
    } finally {
      rmSync(h.root, { recursive: true })
    }
  })

  /** A `pnpm` on PATH that records its arguments and the database endpoints it was given. */
  function fakePnpm(root: string) {
    const bin = resolve(root, 'bin')
    mkdirSync(bin)
    const record = resolve(root, 'pnpm.jsonl')
    writeFileSync(
      resolve(bin, 'pnpm'),
      `#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
const admin = process.env.INTAKE_TEST_ADMIN_URL ? new URL(process.env.INTAKE_TEST_ADMIN_URL) : null
appendFileSync(${JSON.stringify(record)}, JSON.stringify({
  args: process.argv.slice(2),
  adminHost: admin ? admin.host + admin.pathname : null,
  adminPassword: admin ? admin.password : null,
  sandbox: process.env.INTAKE_TEST_ALLOW_CREATE_DATABASE ?? null,
  container: process.env.INTAKE_TEST_PG_CONTAINER ?? null,
  databaseUrl: process.env.INTAKE_DATABASE_URL ?? null,
}) + '\\n')
`,
      { mode: 0o700 },
    )
    const calls = () =>
      existsSync(record)
        ? readFileSync(record, 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line))
        : []
    return { path: `${bin}:${process.env.PATH}`, calls }
  }

  const testServer = {
    Names: 'bench-intake-test-pg',
    Image: 'postgres:17',
    Status: 'Up 1 hour',
    Ports: '127.0.0.1:55434->5432/tcp',
  }
  const testSecret = '7'.repeat(48)
  const SERIAL_FILE = 'tests/dev/dev-stack.functional.serial.test.ts'
  const testServerInspect = {
    Config: {
      Labels: { 'bench-intake.owner': 'intake-test' },
      Env: [`POSTGRES_PASSWORD=${testSecret}`, 'PATH=/usr/bin'],
    },
  }

  for (const [action, args, rest = []] of [
    ['test', ['--filter', '@invimport/intake-server', 'test:pg']],
    ['test:functional', ['--filter', '@invimport/intake-server', 'test:functional']],
    ['e2e', ['--filter', '@invimport/e2e', 'test']],
    [
      'e2e',
      ['--filter', '@invimport/e2e', 'test:journeys', '-g', 'photo'],
      ['test:journeys', '--', '-g', 'photo'],
    ],
    [
      'test:files',
      [
        '--filter',
        '@invimport/intake-server',
        'exec',
        'node',
        'scripts/run-test-files.cjs',
        '--',
        'src/header/routes.integration.test.ts',
        'tests/dev/tooling.functional.test.ts',
      ],
      ['--', 'src/header/routes.integration.test.ts', 'tests/dev/tooling.functional.test.ts'],
    ],
    [
      'test:files',
      [
        '--filter',
        '@invimport/intake-server',
        'exec',
        'node',
        'scripts/run-test-files.cjs',
        '--',
        'src/header/routes.integration.test.ts',
        SERIAL_FILE,
      ],
      // A leading `./` is the same file and reaches the runner without it.
      ['./src/header/routes.integration.test.ts', `tests/../${SERIAL_FILE}`],
    ],
  ] as const) {
    test(`${[action, ...rest].join(' ')} runs against the disposable test server, never the shared one`, () => {
      const h = harness()
      const pnpm = fakePnpm(h.root)
      try {
        const result = h.invoke(
          {
            containers: [legacy],
            volumes: [],
            inspect: { 'bench-intake-test-pg': testServerInspect },
          },
          {
            action,
            rest,
            // A directory cannot be read as an env file: the test routes must not try.
            env: { INTAKE_DEV_STATE: h.directory, PATH: pnpm.path, INTAKE_ENV_FILE: h.root },
          },
        )
        assert.strictEqual(result.status, 0, result.stderr)

        const ups = h.recorded().filter((call) => call[0] === 'compose' && call.includes('up'))
        assert.strictEqual(ups.length, 1)
        const up = ups[0]
        assert.deepEqual(up.slice(up.indexOf('-p')), [
          '-p',
          'bench-intake-test',
          'up',
          '-d',
          '--no-recreate',
          '--wait',
          'intake-test-pg',
        ])
        assert(up[up.indexOf('-f') + 1].endsWith('tooling/intake-test-pg/compose.yaml'))
        const calls = h.recorded()
        const upAt = calls.findIndex((call) => call[0] === 'compose' && call.includes('up'))
        const probeAt = calls.findIndex(
          (call) => call[0] === 'exec' && call.includes('pg_isready') && call.includes('127.0.0.1'),
        )
        assert(probeAt > upAt, 'TCP readiness is checked after the server starts')
        assert(
          !existsSync(resolve(h.directory, 'inventree-db.json')),
          'shared server state untouched',
        )
        assert(
          !existsSync(resolve(h.directory, 'intake-test-db.json')),
          'no checkout state is kept',
        )
        assert(!JSON.stringify(h.recorded()).includes(testSecret), 'no secret in docker argv')
        assert(!(result.stdout + result.stderr).includes(testSecret), 'no secret in output')

        assert.deepEqual(pnpm.calls(), [
          {
            args,
            adminHost: '127.0.0.1:55434/postgres',
            adminPassword: testSecret,
            sandbox: 'owned-sandbox',
            container: 'bench-intake-test-pg',
            databaseUrl: null,
          },
        ])
      } finally {
        rmSync(h.root, { recursive: true })
      }
    })
  }

  for (const action of ['test', 'test:functional']) {
    test(`${action} refuses a file name and names test:files, before Docker`, () => {
      const file = 'src/header/routes.integration.test.ts'
      for (const rest of [[file], ['--', file], ['--test-only']]) {
        const h = harness()
        const pnpm = fakePnpm(h.root)
        try {
          const env = { INTAKE_DEV_STATE: h.directory, PATH: pnpm.path }
          const result = h.invoke({}, { action, rest, env })
          assert.strictEqual(result.status, 1, rest.join(' '))
          assert.match(result.stderr, /takes no arguments.*: pnpm db:intake test:files <files>$/m)
          assert.deepEqual(h.recorded(), [])
          assert.deepEqual(pnpm.calls(), [])
        } finally {
          rmSync(h.root, { recursive: true })
        }
      }
    })
  }

  test('test:files refuses anything but existing integration and functional files, before Docker', (t) => {
    // A file with a matching name outside the package, which exists while the test runs.
    const outside = mkdtempSync(resolve(tmpdir(), 'intake-outside-'))
    writeFileSync(resolve(outside, 'x.integration.test.ts'), '')
    // A directory in the package with a matching name; untracked files there are ignored.
    const directory = `node_modules/.refused-${process.pid}.integration.test.ts`
    mkdirSync(join(PACKAGE_ROOT, directory))
    testCleanup(t).after(() => {
      rmSync(outside, { recursive: true })
      rmSync(join(PACKAGE_ROOT, directory), { recursive: true })
    })
    for (const rest of [
      [],
      [resolve(outside, 'x.integration.test.ts')],
      [relative(PACKAGE_ROOT, resolve(outside, 'x.integration.test.ts'))],
      ['src/config.test.ts'],
      ['src/header/routes.integration.test.ts', 'src/missing.integration.test.ts'],
      [directory],
      ['--test-only'],
    ]) {
      const h = harness()
      const pnpm = fakePnpm(h.root)
      try {
        const result = h.invoke(
          {},
          { action: 'test:files', rest, env: { INTAKE_DEV_STATE: h.directory, PATH: pnpm.path } },
        )
        assert.strictEqual(result.status, 1, rest.join(' '))
        assert.match(result.stderr, /^test_files_must_be_integration_or_functional_files$/m)
        assert.deepEqual(h.recorded(), [])
        assert.deepEqual(pnpm.calls(), [])
      } finally {
        rmSync(h.root, { recursive: true })
      }
    }
  })

  test('test:files --beside-pg refuses a functional file, before Docker', () => {
    const files = ['src/header/routes.integration.test.ts', 'tests/app/startup.functional.test.ts']
    for (const rest of [
      ['--beside-pg', ...files],
      ['--', '--beside-pg', ...files],
    ]) {
      const h = harness()
      try {
        const env = { INTAKE_DEV_STATE: h.directory }
        const result = h.invoke({}, { action: 'test:files', rest, env })
        assert.strictEqual(result.status, 1, rest.join(' '))
        assert.match(result.stderr, /^--beside-pg runs integration files only/m)
        assert.deepEqual(h.recorded(), [])
      } finally {
        rmSync(h.root, { recursive: true })
      }
    }
  })

  test('a test run retries once when another checkout creates the test server first', () => {
    const h = harness()
    const pnpm = fakePnpm(h.root)
    try {
      const result = h.invoke(
        {
          containers: [legacy],
          inspect: { 'bench-intake-test-pg': testServerInspect },
          failOnce: ['compose up'],
        },
        { action: 'test', env: { INTAKE_DEV_STATE: h.directory, PATH: pnpm.path } },
      )
      assert.strictEqual(result.status, 0, result.stderr)
      const ups = h.recorded().filter((call) => call[0] === 'compose' && call.includes('up'))
      assert.strictEqual(ups.length, 2)
      assert.strictEqual(pnpm.calls()[0].adminPassword, testSecret)
    } finally {
      rmSync(h.root, { recursive: true })
    }
  })

  test('the test server is refused when its port, container or secret is not owned', () => {
    const h = harness()
    const pnpm = fakePnpm(h.root)
    try {
      const env = { INTAKE_DEV_STATE: h.directory, PATH: pnpm.path }
      const cases: [Record<string, unknown>, RegExp, boolean][] = [
        [
          { containers: [{ ...testServer, Names: 'someone-else' }] },
          /test_pg_port_not_owned/,
          true,
        ],
        [
          {
            containers: [testServer],
            inspect: { 'bench-intake-test-pg': { Config: { Labels: {} } } },
          },
          /test_pg_not_owned/,
          true,
        ],
        [
          {
            containers: [testServer],
            inspect: {
              'bench-intake-test-pg': { Config: { ...testServerInspect.Config, Env: [] } },
            },
          },
          /test_pg_secret_unreadable/,
          false,
        ],
      ]
      for (const [scenario, refusal, readOnly] of cases) {
        const result = h.invoke(scenario, { action: 'test', env })
        assert.notStrictEqual(result.status, 0)
        assert.match(result.stderr, refusal)
        if (readOnly) {
          assert(h.readOnly(), 'a refusal before starting starts nothing')
        }
      }
      assert.deepEqual(pnpm.calls(), [], 'no tier runs after a refusal')
    } finally {
      rmSync(h.root, { recursive: true })
    }
  })
})
