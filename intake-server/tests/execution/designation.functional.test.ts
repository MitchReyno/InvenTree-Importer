import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonical } from '@invimport/contracts/json'
import { database, transaction } from '#/db/database.ts'
import { reserveApprovedStock } from '#/execution/authority.service.ts'
import { buildRealServerPlan } from '#/execution/effects/stage-effects-plan.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { ExternalGate, publishExclusive } from '#/execution/ownership.service.ts'
import { bindDesignatedProfile, requireDesignatedWriter } from '#/execution/designation.service.ts'
import type { TargetProfile } from '#/inventory/transport.ts'
import {
  designate,
  DesignationRefusal,
  type DesignationInput,
} from '#/operations/designate.service.ts'
import { designationRefusalLine } from '#/operations/designate-input.ts'
import { applyTarget } from '#/operations/apply-target.service.ts'
import { grantManual } from '#/review/grants.ts'
import { executeManualDispatch, type ManualRunnerConfig } from '#/review/runner/runner.service.ts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'

useSystemClock()

describe('designation', () => {
  const LOCAL = 'http://127.0.0.1:4320'
  const EXTERNAL = 'https://inventory.example'
  const WRITER_TOKEN = 'inv-synthetic0writer-20261211'
  const READER_TOKEN = 'inv-synthetic0reader-20261211'
  const ADMIN_TOKEN = 'inv-synthetic0admin-20261211'

  /** The writer's rulesets as recorded (`inventree-1.7.8/user_me_roles_writer.json`), and one it lacks. */
  const WRITER_ROLES = {
    admin: ['view'],
    part_category: ['view', 'add', 'change'],
    part: ['view', 'add', 'change'],
    stock_location: ['view', 'add', 'change'],
    stock: ['view', 'add', 'change'],
    purchase_order: ['view', 'add', 'change'],
    build: null,
  }

  interface ScriptedServer {
    apiVersion?: number
    version?: string
    users?: Record<string, { pk: number; username: string }>
    roles?: Record<string, unknown>
    unreadableUser?: boolean
    /** Names the user by the request's own token, as a hostile server might. */
    echoToken?: boolean
  }

  /**
   * A scripted InvenTree identity server behind the transport's send seam. Shapes follow the pinned
   * API schema (`InfoApi`, `MeUser`, `Role` in `docs/InvenTree API.yaml`) and the recorded
   * replies: an unknown token gets 401 "Invalid token." on every path
   * (`inventree-1.5.0/sequence_invalid_token.json`), `GET /api/` names `apiVersion` 570
   * (`inventree-1.7.8/api_root.json`), `GET /api/user/me/` the token's user and `GET /api/user/me/roles/` its
   * ruleset map. Any other request is a 404.
   */
  function identityServer(script: ScriptedServer = {}) {
    const calls: string[] = []
    const users = script.users ?? {
      [WRITER_TOKEN]: { pk: 41, username: 'intake-writer' },
      [READER_TOKEN]: { pk: 42, username: 'intake-reader' },
      [ADMIN_TOKEN]: { pk: 1, username: 'admin' },
    }
    const send: typeof fetch = async (input, init) => {
      const url = new URL(String(input))
      const token = new Headers(init?.headers).get('authorization')?.replace(/^Token /, '') ?? ''
      const who = users[token]
      calls.push(`${init?.method} ${url.origin}${url.pathname} as ${who?.username ?? 'nobody'}`)
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
      if (!who) {
        return new Response('{"detail":"Invalid token."}', { status: 401 })
      }
      if (url.pathname === '/api/') {
        return json({
          server: 'InvenTree',
          version: script.version ?? '1.7.8',
          apiVersion: script.apiVersion ?? 570,
        })
      }
      if (url.pathname === '/api/user/me/') {
        if (script.unreadableUser) {
          return new Response('<html>', { status: 502 })
        }
        const username = script.echoToken ? token : who.username
        return json({ pk: who.pk, username, is_staff: true })
      }
      if (url.pathname === '/api/user/me/roles/') {
        return json({ user: who.pk, username: who.username, roles: script.roles ?? WRITER_ROLES })
      }
      return new Response('{}', { status: 404 })
    }
    return { calls, send }
  }

  async function designationFixture(
    profile: 'protected-read-only' | 'owned-disposable' = 'protected-read-only',
  ) {
    const db = await isolatedDatabase()
    const identity = await seedAuthority(db.pool, { profile })
    const root = await realpath(await mkdtemp(join(tmpdir(), 'bench-designation-')))
    const gateRoot = join(root, 'gate')
    const input = (overrides: Partial<DesignationInput> = {}): DesignationInput => ({
      targetId: identity.target,
      origin: LOCAL,
      label: 'Bench stock',
      gateRoot,
      writerToken: WRITER_TOKEN,
      readerToken: READER_TOKEN,
      ...overrides,
    })

    async function created() {
      const rows = await db.pool.query(
        `SELECT (SELECT count(*) FROM executor_deployment WHERE target_id=$1)::int AS deployments,
              (SELECT count(*) FROM deployment_designation WHERE target_id=$1)::int AS designations,
              (SELECT profile FROM target WHERE id=$1) AS profile`,
        [identity.target],
      )
      const activation = await readFile(join(gateRoot, 'activation.json'), 'utf8').catch(() => null)
      const gate = await stat(gateRoot).then(
        () => true,
        () => false,
      )
      return { ...rows.rows[0], activation, gate }
    }

    async function close() {
      await db.dispose()
      await rm(root, { recursive: true, force: true })
    }

    return { db, identity, root, gateRoot, input, created, close }
  }

  async function refusal(promise: Promise<unknown>) {
    const error = await promise.then(
      () => assert.fail('designation was not refused'),
      (thrown: unknown) => thrown,
    )
    assert.ok(error instanceof DesignationRefusal, String(error))
    const exposed = [
      error.message,
      String(error.stack),
      JSON.stringify(error),
      designationRefusalLine(error),
    ].join('\n')
    for (const secret of [WRITER_TOKEN, READER_TOKEN]) {
      assert.ok(!exposed.includes(secret), 'a refusal never carries a token')
    }
    return error
  }

  const NOTHING = {
    deployments: 0,
    designations: 0,
    profile: 'protected-read-only',
    activation: null,
    gate: false,
  }

  test('designating the local stack reads only identity and creates one bound deployment, gate and activation', async () => {
    const fixture = await designationFixture()
    const server = identityServer()
    try {
      const result = await designate(fixture.db.pool, fixture.input(), server.send)

      assert.strictEqual(result.outcome, 'designated')
      assert.deepEqual(server.calls, [
        'GET http://127.0.0.1:4320/api/ as intake-writer',
        'GET http://127.0.0.1:4320/api/user/me/ as intake-writer',
        'GET http://127.0.0.1:4320/api/user/me/ as intake-reader',
        'GET http://127.0.0.1:4320/api/user/me/roles/ as intake-writer',
      ])
      const deployment = (
        await fixture.db.pool.query('SELECT * FROM executor_deployment WHERE target_id=$1', [
          fixture.identity.target,
        ])
      ).rows
      assert.strictEqual(deployment.length, 1)
      assert.deepEqual(
        {
          id: deployment[0].id,
          origin: deployment[0].origin,
          build: deployment[0].build,
          capability: deployment[0].capability,
          context: deployment[0].context_id,
        },
        {
          id: result.deploymentId,
          origin: LOCAL,
          build: 'bench-effects/5',
          capability: 'inventree-effects/2',
          context: fixture.identity.context,
        },
      )
      const designation = (
        await fixture.db.pool.query('SELECT * FROM deployment_designation WHERE target_id=$1', [
          fixture.identity.target,
        ])
      ).rows
      assert.deepEqual(
        designation.map((row) => ({
          deployment: row.deployment_id,
          kind: row.kind,
          label: row.label,
          writer: [row.writer_user_id, row.writer_username],
          api: row.api_version,
        })),
        [
          {
            deployment: result.deploymentId,
            kind: 'local',
            label: 'Bench stock',
            writer: ['41', 'intake-writer'],
            api: 570,
          },
        ],
      )
      const state = await fixture.created()
      assert.strictEqual(state.profile, 'designated-inventree')
      assert.strictEqual(
        state.activation,
        canonical({
          enabled: true,
          deploymentId: result.deploymentId,
          epoch: deployment[0].epoch,
          targetId: fixture.identity.target,
          contextId: fixture.identity.context,
          origin: LOCAL,
          continuity: deployment[0].continuity,
          build: 'bench-effects/5',
          capability: 'inventree-effects/2',
          targetClass: 'designated',
        }),
      )
      for (const directory of [fixture.gateRoot, join(fixture.gateRoot, 'witnesses')]) {
        assert.strictEqual((await stat(directory)).mode & 0o777, 0o700)
      }
      assert.strictEqual(
        (await stat(join(fixture.gateRoot, 'activation.json'))).mode & 0o777,
        0o600,
      )

      const claim = await fixture.db.pool.query(
        'SELECT claim_root FROM executor_target_claim WHERE target_id=$1',
        [fixture.identity.target],
      )
      assert.deepEqual(claim.rows, [{ claim_root: fixture.gateRoot }], 'writers must use this gate')

      // The gate the runner checks accepts this activation for the designated deployment.
      await new ExternalGate(fixture.gateRoot).check(fixture.db.pool, {
        deploymentId: result.deploymentId,
        epoch: deployment[0].epoch,
        targetId: fixture.identity.target,
        contextId: fixture.identity.context,
        continuity: deployment[0].continuity,
        build: 'bench-effects/5',
        capability: 'inventree-effects/2',
      } as never)

      const stored = await fixture.db.pool.query(
        `SELECT row_to_json(d)::text AS deployment, row_to_json(g)::text AS designation
       FROM executor_deployment d JOIN deployment_designation g ON g.deployment_id=d.id`,
      )
      const everything = JSON.stringify(stored.rows) + state.activation
      assert.ok(!everything.includes(WRITER_TOKEN) && !everything.includes(READER_TOKEN))
    } finally {
      await fixture.close()
    }
  })

  test('an external HTTPS origin is designated only when the operator retypes it exactly', async () => {
    const fixture = await designationFixture()
    const server = identityServer()
    try {
      for (const confirmOrigin of [
        undefined,
        'https://inventory.exampl',
        'https://Inventory.example',
      ]) {
        const error = await refusal(
          designate(
            fixture.db.pool,
            fixture.input({ origin: EXTERNAL, confirmOrigin }),
            server.send,
          ),
        )
        assert.strictEqual(error.code, 'designation_not_confirmed')
      }
      assert.deepEqual(server.calls, [], 'no request before the origin is confirmed')
      assert.deepEqual(await fixture.created(), NOTHING)

      const result = await designate(
        fixture.db.pool,
        fixture.input({ origin: EXTERNAL, confirmOrigin: EXTERNAL }),
        server.send,
      )
      assert.strictEqual(result.origin, EXTERNAL)
      const kind = await fixture.db.pool.query('SELECT kind FROM deployment_designation')
      assert.deepEqual(kind.rows, [{ kind: 'external' }])
    } finally {
      await fixture.close()
    }
  })

  test('origins other than the local stack or a canonical HTTPS origin are refused before any request', async () => {
    const fixture = await designationFixture()
    const server = identityServer()
    try {
      for (const origin of [
        'http://inventory.example',
        'http://localhost:4320',
        'http://127.0.0.1:4321',
        'https://inventory.example/',
        'https://inventory.example:443',
        'https://user@inventory.example',
        'https://[::1]',
        'https://a_b.example',
      ]) {
        const error = await refusal(
          designate(fixture.db.pool, fixture.input({ origin, confirmOrigin: origin }), server.send),
        )
        assert.strictEqual(error.code, 'designation_origin_refused', origin)
      }
      assert.deepEqual(server.calls, [])
      assert.deepEqual(await fixture.created(), NOTHING)
    } finally {
      await fixture.close()
    }
  })

  test('an unsupported server version is refused after the version read alone', async () => {
    const fixture = await designationFixture()
    const server = identityServer({ version: '1.5.0', apiVersion: 530 })
    try {
      const error = await refusal(designate(fixture.db.pool, fixture.input(), server.send))

      assert.strictEqual(error.code, 'designation_version_unsupported')
      assert.deepEqual(server.calls, ['GET http://127.0.0.1:4320/api/ as intake-writer'])
      assert.deepEqual(await fixture.created(), NOTHING)
    } finally {
      await fixture.close()
    }
  })

  test('a writer token of the read token’s user, or one missing a permission, creates nothing', async () => {
    const fixture = await designationFixture()
    try {
      const sameUser = await refusal(
        designate(
          fixture.db.pool,
          fixture.input({ readerToken: WRITER_TOKEN }),
          identityServer().send,
        ),
      )
      assert.strictEqual(sameUser.code, 'designation_writer_not_separate')

      const withoutStockAdd = identityServer({
        roles: { ...WRITER_ROLES, stock: ['view', 'change'], purchase_order: null },
      })
      const missing = await refusal(
        designate(fixture.db.pool, fixture.input(), withoutStockAdd.send),
      )
      assert.strictEqual(missing.code, 'designation_permission_missing')
      assert.deepEqual(missing.missing, [
        'stock.add',
        'purchase_order.add',
        'purchase_order.change',
      ])
      assert.strictEqual(
        designationRefusalLine(missing),
        '{"event":"designation_refused","code":"designation_permission_missing","missing":["stock.add","purchase_order.add","purchase_order.change"]}',
      )

      const unreadable = await refusal(
        designate(fixture.db.pool, fixture.input(), identityServer({ unreadableUser: true }).send),
      )
      assert.strictEqual(unreadable.code, 'designation_server_unreadable')
      assert.deepEqual(await fixture.created(), NOTHING)
    } finally {
      await fixture.close()
    }
  })

  test('an owned fake’s target, or an unknown one, is never designated', async () => {
    const owned = await designationFixture('owned-disposable')
    try {
      const error = await refusal(designate(owned.db.pool, owned.input(), identityServer().send))
      assert.strictEqual(error.code, 'designation_target_refused')
      assert.deepEqual(await owned.created(), { ...NOTHING, profile: 'owned-disposable' })

      const unknown = await refusal(
        designate(owned.db.pool, owned.input({ targetId: randomUUID() }), identityServer().send),
      )
      assert.strictEqual(unknown.code, 'designation_target_unknown')
    } finally {
      await owned.close()
    }
  })

  test('designating again is refused and changes nothing', async () => {
    const fixture = await designationFixture()
    try {
      await designate(fixture.db.pool, fixture.input(), identityServer().send)
      const before = await fixture.created()

      for (const again of [
        fixture.input(),
        fixture.input({ origin: EXTERNAL, confirmOrigin: EXTERNAL }),
        fixture.input({ gateRoot: join(fixture.root, 'other-gate'), writerToken: ADMIN_TOKEN }),
        // The same writer can't add a second activation in another gate either.
        fixture.input({ gateRoot: join(fixture.root, 'other-gate') }),
      ]) {
        const error = await refusal(designate(fixture.db.pool, again, identityServer().send))
        assert.strictEqual(error.code, 'designation_exists')
      }

      assert.deepEqual(await fixture.created(), before)
    } finally {
      await fixture.close()
    }
  })

  test('a target designated on the fourth effects version is refused before any request, and not moved', async () => {
    const fixture = await designationFixture()
    try {
      await designate(fixture.db.pool, fixture.input(), identityServer().send)
      // As a build before the fifth version recorded it; the row is otherwise immutable.
      await transaction(fixture.db.pool, async (client) => {
        await client.query('SET LOCAL session_replication_role = replica')
        await client.query(
          "UPDATE executor_deployment SET build='bench-effects/4', capability='inventree-effects/1'",
        )
      })
      for (const activated of [true, false]) {
        if (!activated) {
          await rm(join(fixture.gateRoot, 'activation.json'))
        }
        const before = await fixture.created()
        const server = identityServer()
        const error = await refusal(designate(fixture.db.pool, fixture.input(), server.send))
        assert.strictEqual(error.code, 'designation_exists')
        assert.deepEqual(server.calls, [])
        assert.deepEqual(await fixture.created(), before)
      }
      const deployments = await fixture.db.pool.query('SELECT capability FROM executor_deployment')
      assert.deepEqual(deployments.rows, [{ capability: 'inventree-effects/1' }])
    } finally {
      await fixture.close()
    }
  })

  // Root ignores directory modes, so the read-only gate below can't stand in for a crash.
  const runningAsRoot = process.getuid?.() === 0

  test(
    'a designation stopped before its activation cannot write, and running it again finishes it',
    { skip: runningAsRoot /* 'a read-only gate does not stop root' */ },
    async () => {
      const fixture = await designationFixture()
      try {
        // A gate that can't take the activation stands in for a crash between the commit and it.
        await mkdir(join(fixture.gateRoot, 'witnesses'), { recursive: true, mode: 0o700 })
        await chmod(fixture.gateRoot, 0o500)
        const stopped = await refusal(
          designate(fixture.db.pool, fixture.input(), identityServer().send),
        )
        assert.strictEqual(stopped.code, 'designation_gate_refused')
        const half = await fixture.created()
        assert.deepEqual(
          { ...half },
          {
            deployments: 1,
            designations: 1,
            profile: 'designated-inventree',
            activation: null,
            gate: true,
          },
        )
        await expect(new ExternalGate(fixture.gateRoot).activation()).rejects.toThrow(
          /ENOENT|private/,
        )

        await chmod(fixture.gateRoot, 0o700)
        // A crash while writing the activation leaves at most an unlinked temporary file.
        await writeFile(join(fixture.gateRoot, '.activation-crashed.tmp'), '{"enabled":tr', {
          mode: 0o600,
        })
        const otherWriter = await refusal(
          designate(
            fixture.db.pool,
            fixture.input({ writerToken: ADMIN_TOKEN }),
            identityServer().send,
          ),
        )
        assert.strictEqual(
          otherWriter.code,
          'designation_exists',
          'only the same writer finishes it',
        )

        const finished = await designate(fixture.db.pool, fixture.input(), identityServer().send)
        assert.strictEqual(finished.outcome, 'activation_completed')
        const done = await fixture.created()
        assert.strictEqual(done.deployments, 1)
        assert.strictEqual(JSON.parse(done.activation).deploymentId, finished.deploymentId)
        assert.strictEqual((await new ExternalGate(fixture.gateRoot).activation()).enabled, true)
      } finally {
        await fixture.close()
      }
    },
  )

  test('an activation is published whole or not at all', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'bench-publish-')))
    try {
      const path = join(root, 'activation.json')
      await publishExclusive(path, '{"enabled":true}')
      assert.strictEqual(await readFile(path, 'utf8'), '{"enabled":true}')
      assert.strictEqual((await stat(path)).mode & 0o777, 0o600)

      await expect(publishExclusive(path, '{"enabled":false}')).rejects.toThrow(/EEXIST/)
      assert.strictEqual(await readFile(path, 'utf8'), '{"enabled":true}')
      assert.deepEqual(await readdir(root), ['activation.json'], 'no temporary file is left')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('a gate that holds anything, or that another target uses, is refused before any write', async () => {
    const fixture = await designationFixture()
    const other = await seedAuthority(fixture.db.pool, { profile: 'owned-disposable' })
    const server = identityServer()
    try {
      const foreign = canonical({ enabled: true, deploymentId: randomUUID() })
      await mkdir(join(fixture.gateRoot, 'witnesses'), { recursive: true, mode: 0o700 })
      await writeFile(join(fixture.gateRoot, 'activation.json'), foreign, { mode: 0o600 })
      const withActivation = await refusal(designate(fixture.db.pool, fixture.input(), server.send))
      assert.strictEqual(withActivation.code, 'designation_gate_refused')
      assert.strictEqual(await readFile(join(fixture.gateRoot, 'activation.json'), 'utf8'), foreign)

      await rm(join(fixture.gateRoot, 'activation.json'))
      await writeFile(join(fixture.gateRoot, 'witnesses', 'w.json'), '{}', { mode: 0o600 })
      const withWitness = await refusal(designate(fixture.db.pool, fixture.input(), server.send))
      assert.strictEqual(withWitness.code, 'designation_gate_refused')

      await rm(fixture.gateRoot, { recursive: true })
      await mkdir(fixture.gateRoot, { mode: 0o755 })
      await chmod(fixture.gateRoot, 0o755)
      const shared = await refusal(designate(fixture.db.pool, fixture.input(), server.send))
      assert.strictEqual(shared.code, 'designation_gate_refused')

      await rm(fixture.gateRoot, { recursive: true })
      const missingParent = await refusal(
        designate(
          fixture.db.pool,
          fixture.input({ gateRoot: join(fixture.root, 'absent', 'gate') }),
          server.send,
        ),
      )
      assert.strictEqual(missingParent.code, 'designation_gate_refused')

      await fixture.db.pool.query(
        'INSERT INTO executor_target_claim(target_id, claim_root) VALUES ($1, $2)',
        [other.target, fixture.gateRoot],
      )
      const claimed = await refusal(designate(fixture.db.pool, fixture.input(), server.send))
      assert.strictEqual(claimed.code, 'designation_gate_in_use')
      assert.deepEqual(await fixture.created(), NOTHING)
    } finally {
      await fixture.close()
    }
  })

  test('a claim location belongs to one target', async () => {
    const fixture = await designationFixture()
    const other = await seedAuthority(fixture.db.pool, { profile: 'owned-disposable' })
    try {
      const claim = (target: string) =>
        fixture.db.pool.query(
          'INSERT INTO executor_target_claim(target_id, claim_root) VALUES ($1, $2)',
          [target, '/var/lib/intake/apply'],
        )
      await claim(other.target)
      await expect(claim(fixture.identity.target)).rejects.toThrow(
        /claim_root_bound_to_another_target/,
      )
    } finally {
      await fixture.close()
    }
  })

  test('targets that already shared a claim location before 0069 keep re-binding their own rows', async () => {
    const fixture = await designationFixture()
    const other = await seedAuthority(fixture.db.pool, { profile: 'owned-disposable' })
    try {
      const shared = '/var/lib/intake/apply'
      await fixture.db.pool.query(
        'ALTER TABLE executor_target_claim DISABLE TRIGGER executor_target_claim_root_bound',
      )
      for (const target of [other.target, fixture.identity.target]) {
        await fixture.db.pool.query(
          'INSERT INTO executor_target_claim(target_id, claim_root) VALUES ($1, $2)',
          [target, shared],
        )
      }
      await fixture.db.pool.query(
        'ALTER TABLE executor_target_claim ENABLE TRIGGER executor_target_claim_root_bound',
      )
      // The owned writer's gate check, `requireWriterClaimLocation`, re-inserts on every pass.
      for (const target of [other.target, fixture.identity.target]) {
        await fixture.db.pool.query(
          'INSERT INTO executor_target_claim(target_id, claim_root) VALUES ($1, $2) ON CONFLICT (target_id) DO NOTHING',
          [target, shared],
        )
      }
    } finally {
      await fixture.close()
    }
  })

  test('a target without a context, or an origin another target uses, is refused before any write', async () => {
    const fixture = await designationFixture()
    const other = await seedAuthority(fixture.db.pool, { profile: 'protected-read-only' })
    try {
      await designate(
        fixture.db.pool,
        fixture.input({
          targetId: other.target,
          origin: EXTERNAL,
          confirmOrigin: EXTERNAL,
          gateRoot: join(fixture.root, 'other-gate'),
        }),
        identityServer().send,
      )
      const inUse = await refusal(
        designate(
          fixture.db.pool,
          fixture.input({ origin: EXTERNAL, confirmOrigin: EXTERNAL }),
          identityServer().send,
        ),
      )
      assert.strictEqual(inUse.code, 'designation_origin_in_use')
      assert.deepEqual(await fixture.created(), NOTHING)

      const contextless = randomUUID()
      await fixture.db.pool.query(
        `INSERT INTO target(id, current_context_id, profile) VALUES ($1, NULL, 'protected-read-only')`,
        [contextless],
      )
      const noContext = await refusal(
        designate(fixture.db.pool, fixture.input({ targetId: contextless }), identityServer().send),
      )
      assert.strictEqual(noContext.code, 'designation_target_refused')
      assert.deepEqual(await fixture.created(), NOTHING)
    } finally {
      await fixture.close()
    }
  })

  test('a server that echoes a token back is refused before the token is stored or printed', async () => {
    const fixture = await designationFixture()
    try {
      const echoed = await refusal(
        designate(fixture.db.pool, fixture.input(), identityServer({ echoToken: true }).send),
      )
      assert.strictEqual(echoed.code, 'designation_token_echoed')
      assert.deepEqual(await fixture.created(), NOTHING)
    } finally {
      await fixture.close()
    }
  })

  test('the designation command reports a refusal without a token or a token file path', async () => {
    const fixture = await designationFixture()
    try {
      const writerFile = join(fixture.root, 'writer-token-file')
      const readerFile = join(fixture.root, 'reader-token-file')
      await writeFile(writerFile, WRITER_TOKEN, { mode: 0o600 })
      await writeFile(readerFile, READER_TOKEN, { mode: 0o600 })
      const command = (origin: string) =>
        promisify(execFile)(
          process.execPath,
          [
            '--import',
            'tsx',
            'src/operations/designate-main.ts',
            `--target=${fixture.identity.target}`,
            `--origin=${origin}`,
            '--label=Bench stock',
            `--gate-root=${fixture.gateRoot}`,
            `--writer-token-file=${writerFile}`,
            `--reader-token-file=${readerFile}`,
          ],
          { env: { ...process.env, INTAKE_OP_DATABASE_URL: fixture.db.url } },
        ).then(
          () => assert.fail('designation was not refused'),
          (error: { stdout: string; stderr: string }) => `${error.stdout}${error.stderr}`,
        )

      const unconfirmed = await command(EXTERNAL)
      await chmod(writerFile, 0o644)
      const shared = await command(LOCAL)

      assert.strictEqual(
        unconfirmed.trim(),
        '{"event":"designation_refused","code":"designation_not_confirmed"}',
      )
      assert.strictEqual(
        shared.trim(),
        '{"event":"designation_refused","code":"designation_token_file_refused"}',
      )
      for (const output of [unconfirmed, shared]) {
        for (const secret of [WRITER_TOKEN, READER_TOKEN, writerFile, readerFile, fixture.root]) {
          assert.ok(!output.includes(secret), 'no token or token file path in the output')
        }
      }
      assert.deepEqual(await fixture.created(), NOTHING)
    } finally {
      await fixture.close()
    }
  })

  test('the database keeps a designated deployment bound to its designation and target', async () => {
    const fixture = await designationFixture()
    try {
      const { target, context } = fixture.identity
      const insert = (origin: string, capability: string, build = 'bench-effects/4') =>
        fixture.db.pool.query('INSERT INTO executor_deployment VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [
          randomUUID(),
          randomUUID(),
          target,
          context,
          origin,
          'designated-inventree-1',
          build,
          capability,
        ])
      await expect(insert(EXTERNAL, 'inventree-effects/1')).rejects.toThrow(
        /deployment_target_profile_mismatch/,
      )
      await fixture.db.pool.query(`UPDATE target SET profile='designated-inventree' WHERE id=$1`, [
        target,
      ])
      await expect(
        insert('http://127.0.0.1:4399', 'owned-fake-effects/3', 'bench-effects/3'),
      ).rejects.toThrow(/deployment_target_profile_mismatch/)
      for (const origin of [
        'https://Inventory.example',
        'https://inventory.example/',
        'https://inventory.example:443',
        'https://inventory.example:70000',
        'http://inventory.example',
        'http://127.0.0.1:4321',
      ]) {
        await expect(insert(origin, 'inventree-effects/1'), origin).rejects.toThrow(
          /deployment_origin_not_canonical/,
        )
      }
      await expect(insert(EXTERNAL, 'inventree-effects/1', 'bench-effects/3')).rejects.toThrow(
        /executor_deployment_designated_build/,
      )
      await expect(insert(EXTERNAL, 'inventree-effects/1')).rejects.toThrow(
        /designated_deployment_without_designation/,
      )
      // Before any deployment the profile may change; once one exists it may not.
      await designate(fixture.db.pool, fixture.input(), identityServer().send)
      await expect(
        fixture.db.pool.query(`UPDATE target SET profile='protected-read-only' WHERE id=$1`, [
          target,
        ]),
      ).rejects.toThrow(/target_profile_bound_to_deployment/)
      await expect(
        fixture.db.pool.query(`UPDATE deployment_designation SET label='Other'`),
      ).rejects.toThrow(/immutable_authority/)
      await expect(fixture.db.pool.query('DELETE FROM deployment_designation')).rejects.toThrow(
        /immutable_authority/,
      )
      await expect(
        fixture.db.pool.query(
          `INSERT INTO deployment_designation(deployment_id,target_id,context_id,kind,label,writer_username,writer_user_id,api_version)
         SELECT deployment_id,target_id,context_id,'external',label,writer_username,writer_user_id,api_version
         FROM deployment_designation`,
        ),
      ).rejects.toThrow(/designation_deployment_mismatch|duplicate key/)
    } finally {
      await fixture.close()
    }
  })

  test('the runner binds a designated profile only to its designation and refuses a changed writer', async () => {
    const fixture = await designationFixture()
    const runnerRole = `intake_${randomUUID().replaceAll('-', '')}`
    let runner: ReturnType<typeof database> | undefined
    try {
      const { deploymentId } = await designate(
        fixture.db.pool,
        fixture.input({ origin: EXTERNAL, confirmOrigin: EXTERNAL }),
        identityServer().send,
      )
      const password = randomUUID()
      await fixture.db.pool.query(
        `CREATE ROLE ${runnerRole} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 4`,
      )
      await grantManual(fixture.db.pool, runnerRole, 'runner')
      const url = new URL(fixture.db.url)
      url.username = runnerRole
      url.password = password
      runner = database(url.toString())
      const profile: TargetProfile = {
        kind: 'designated-inventree',
        targetId: fixture.identity.target,
        contextId: fixture.identity.context,
        origin: EXTERNAL,
        protectedOrigins: ['http://127.0.0.1:4300'],
        credential: WRITER_TOKEN,
        effectsCapability: 'inventree-effects/2',
      }

      const bound = await bindDesignatedProfile(runner.pool, deploymentId, profile)
      assert.strictEqual(bound.designatedOrigin, EXTERNAL)
      for (const mismatch of [
        { origin: 'https://other.example' },
        { targetId: randomUUID() },
        { contextId: randomUUID() },
        { effectsCapability: 'owned-fake-effects/5' as const },
        { effectsCapability: 'inventree-effects/1' as const },
      ]) {
        await expect(
          bindDesignatedProfile(runner.pool, deploymentId, { ...profile, ...mismatch }),
        ).rejects.toThrow(/apply_runner_profile_refused/)
      }
      await expect(bindDesignatedProfile(runner.pool, randomUUID(), profile)).rejects.toThrow(
        /apply_runner_profile_refused/,
      )

      const server = identityServer()
      await requireDesignatedWriter(runner.pool, deploymentId, bound, server.send)
      await expect(
        requireDesignatedWriter(
          runner.pool,
          deploymentId,
          { ...bound, credential: ADMIN_TOKEN },
          server.send,
        ),
      ).rejects.toThrow(/writer_identity_changed/)
      const renamed = identityServer({
        users: { [WRITER_TOKEN]: { pk: 41, username: 'someone-else' } },
      })
      await expect(
        requireDesignatedWriter(runner.pool, deploymentId, bound, renamed.send),
      ).rejects.toThrow(/writer_identity_changed/)
      await expect(
        requireDesignatedWriter(
          runner.pool,
          deploymentId,
          bound,
          identityServer({ unreadableUser: true }).send,
        ),
      ).rejects.toThrow(/writer_identity_unreadable/)
      // A revoked or expired token gets 401, which also can't say whose token it is.
      await expect(
        requireDesignatedWriter(
          runner.pool,
          deploymentId,
          bound,
          identityServer({ users: {} }).send,
        ),
      ).rejects.toThrow(/writer_identity_unreadable/)
      const echoed = await requireDesignatedWriter(
        runner.pool,
        deploymentId,
        bound,
        identityServer({ echoToken: true }).send,
      ).then(
        () => assert.fail('an echoed token was accepted'),
        (error: unknown) => error as Error,
      )
      assert.strictEqual(
        echoed.message,
        'writer_identity_unreadable',
        'an echo is refused as unreadable',
      )
      assert.ok(!`${echoed.message}${echoed.stack}`.includes(WRITER_TOKEN))
      const CHECKS = [
        'GET https://inventory.example/api/',
        'GET https://inventory.example/api/user/me/',
      ]
      assert.deepEqual(
        [...new Set(server.calls.map((call) => call.replace(/ as .*/, '')))],
        CHECKS,
        'nothing but the two checks was sent',
      )
      const upgraded = identityServer({ version: '1.8.0', apiVersion: 600 })
      await expect(
        requireDesignatedWriter(runner.pool, deploymentId, bound, upgraded.send),
      ).rejects.toThrow(/server_version_unsupported/)
      assert.deepEqual(upgraded.calls, [`${CHECKS[0]} as intake-writer`])

      // The check runs before any dispatch is claimed. A changed writer only makes a dispatch wait,
      // so a permanent refusal, such as a dispatch that does not exist, still fails it.
      const config: ManualRunnerConfig = {
        runnerDatabaseUrl: url.toString(),
        schedulerDatabaseUrl: url.toString(),
        applyDatabaseUrl: url.toString(),
        gateRoot: fixture.gateRoot,
        deploymentId,
        profile: { ...bound, credential: ADMIN_TOKEN },
      }
      const reads = server.calls.length
      const payload = { runId: randomUUID() }
      await expect(
        executeManualDispatch(runner.pool, config, 'manual-no-dispatch', payload, server.send),
      ).rejects.toThrow(/manual_dispatch_authority_missing/)
      assert.strictEqual(
        server.calls.length,
        reads + 2,
        'the version and the writer were read first',
      )
      await expect(
        executeManualDispatch(
          runner.pool,
          { ...config, profile: bound },
          'manual-no-dispatch',
          payload,
          server.send,
        ),
      ).rejects.toThrow(/manual_dispatch_authority_missing/)
    } finally {
      await runner?.close()
      await fixture.db.pool.query(`DROP OWNED BY ${runnerRole}`).catch(() => undefined)
      await fixture.db.pool.query(`DROP ROLE IF EXISTS ${runnerRole}`).catch(() => undefined)
      await fixture.close()
    }
  })

  test('an earlier effects plan is refused for a designated deployment before anything is reserved', async () => {
    const fixture = await designationFixture()
    try {
      await designate(fixture.db.pool, fixture.input(), identityServer().send)
      const deployment = (
        await fixture.db.pool.query('SELECT * FROM executor_deployment WHERE target_id=$1', [
          fixture.identity.target,
        ])
      ).rows[0]
      const originalSourceKey = randomUUID()
      const contributionKey = randomUUID()
      const input = {
        deploymentId: deployment.id,
        targetId: deployment.target_id,
        contextId: deployment.context_id,
        epoch: deployment.epoch,
        continuity: deployment.continuity,
        sourceId: randomUUID(),
        originalSourceKey,
        mediaConfigured: false,
        mediaInputsDigest: 'e'.repeat(64),
        parts: [],
        partAttachments: [],
        locations: [],
        companies: [],
        operations: [
          {
            operationKey: randomUUID(),
            contributionKey,
            part: '144',
            partOperationKey: null,
            location: '43',
            locationOperationKey: null,
            quantity: '1',
            barcode: contributionBarcode(originalSourceKey, contributionKey),
          },
        ],
        evidence: [],
        attachments: [],
        partImages: [],
        gapsFills: [],
      }
      const reserve = (built: { bytes: Buffer; digest: Buffer }) =>
        transaction(fixture.db.pool, (client) =>
          reserveApprovedStock(client, {
            approvalId: randomUUID(),
            preparationId: randomUUID(),
            runId: randomUUID(),
            commandId: randomUUID(),
            actorId: fixture.identity.actor,
            bytes: built.bytes,
            digest: built.digest,
          }),
        )
      // The deployment is for `inventree-effects/2`, which a plan must name to get past this check.
      await expect(reserve(buildRealServerPlan(input, 'inventree-effects/1'))).rejects.toThrow(
        /deployment_binding_mismatch/,
      )
      await expect(reserve(buildRealServerPlan(input, 'inventree-effects/2'))).rejects.toThrow(
        /original_source_authority_missing/,
      )
      const runs = await fixture.db.pool.query('SELECT count(*)::int AS count FROM executor_run')
      assert.strictEqual(runs.rows[0].count, 0)
    } finally {
      await fixture.close()
    }
  })

  test('where approvals write follows the deployment: designated local or external, owned, or none', async () => {
    const local = await designationFixture()
    const external = await designationFixture()
    const owned = await designationFixture('owned-disposable')
    try {
      const server = identityServer()
      const localResult = await designate(local.db.pool, local.input(), server.send)
      const externalResult = await designate(
        external.db.pool,
        external.input({ origin: EXTERNAL, confirmOrigin: EXTERNAL, label: 'Workshop InvenTree' }),
        server.send,
      )
      assert.strictEqual(localResult.outcome, 'designated')
      assert.strictEqual(externalResult.outcome, 'designated')
      assert.deepEqual(
        await applyTarget(local.db.pool, localResult.deploymentId, local.identity.target),
        {
          writes: 'local_inventree',
          label: 'Bench stock',
          writer: 'intake-writer',
          stockDetails: true,
          purchaseOrders: false,
        },
      )
      assert.deepEqual(
        await applyTarget(external.db.pool, externalResult.deploymentId, external.identity.target),
        {
          writes: 'designated_server',
          label: 'Workshop InvenTree',
          writer: 'intake-writer',
          stockDetails: true,
          purchaseOrders: false,
        },
      )
      const none = {
        writes: 'none' as const,
        label: null,
        writer: null,
        stockDetails: false,
        purchaseOrders: false,
      }
      // No deployment, an unknown one, or another target's.
      assert.deepEqual(await applyTarget(local.db.pool, undefined, local.identity.target), none)
      assert.deepEqual(await applyTarget(local.db.pool, randomUUID(), local.identity.target), none)
      assert.deepEqual(
        await applyTarget(local.db.pool, localResult.deploymentId, randomUUID()),
        none,
      )

      const deploymentId = randomUUID()
      // As `tests/support/manual.ts` provisions an owned fake's deployment.
      await owned.db.pool.query('INSERT INTO executor_deployment VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [
        deploymentId,
        randomUUID(),
        owned.identity.target,
        owned.identity.context,
        'http://127.0.0.1:4999',
        'manual-owned-fake-1',
        'bench-effects/4',
        'owned-fake-effects/4',
      ])
      assert.deepEqual(await applyTarget(owned.db.pool, deploymentId, owned.identity.target), {
        writes: 'owned_test',
        label: null,
        writer: null,
        stockDetails: false,
        purchaseOrders: false,
      })
    } finally {
      await local.close()
      await external.close()
      await owned.close()
    }
  })
})
