import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { chmod, readFile, readdir, symlink, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  RUNTIME_PRIVILEGES,
  activateEffectsDeployment,
  type EffectsActivationInput,
  type PublicationFiles,
} from '#/operations/effects-activation.service.ts'
import { bindManualClaimLocation } from '#/review/cutover.service.ts'
import { manualFixture } from '#test/support/manual.ts'
import { approved, prepared } from '#test/support/effects-cutover.ts'

useSystemClock()

describe('effects-activation', () => {
  type Fixture = Awaited<ReturnType<typeof manualFixture>>

  function activationInput(
    fixture: Fixture,
    overrides: Partial<EffectsActivationInput> = {},
  ): EffectsActivationInput {
    return {
      runnerConfigPath: fixture.runnerConfigPath,
      actorId: fixture.identity.actor,
      ...overrides,
    }
  }

  /** The trusted bind, for a target whose earlier writer hasn't applied yet. */
  const bind = (fixture: Fixture) =>
    bindManualClaimLocation(fixture.db.pool, {
      runnerConfigPath: fixture.runnerConfigPath,
      earlierWriterExited: true,
    })

  const activate = (
    fixture: Fixture,
    overrides: Partial<EffectsActivationInput> = {},
    beforePublish?: () => Promise<void>,
    afterPredecessorAside?: () => Promise<void>,
    publicationFiles?: Partial<PublicationFiles>,
    beforeSwitch?: () => Promise<void>,
  ) =>
    activateEffectsDeployment(fixture.db.pool, activationInput(fixture, overrides), {
      enabled: true,
      ...(beforeSwitch ? { beforeSwitch } : {}),
      ...(beforePublish ? { beforePublish } : {}),
      ...(afterPredecessorAside ? { afterPredecessorAside } : {}),
      ...(publicationFiles ? { publicationFiles } : {}),
    })

  /** Everything the command may change: deployments, the fence, the switch, the gate and the configurations. */
  async function activationState(fixture: Fixture) {
    const rows = async (sql: string) => (await fixture.db.pool.query(sql)).rows
    const file = async (path: string) => readFile(path, 'utf8').catch(() => null)
    return {
      deployments: await rows('SELECT * FROM executor_deployment ORDER BY id'),
      cutovers: await rows('SELECT * FROM executor_effects_cutover ORDER BY id'),
      switches: await rows('SELECT * FROM executor_effects_switch ORDER BY cutover_id'),
      retirements: await rows('SELECT * FROM executor_run_retirement ORDER BY run_id'),
      claims: await rows('SELECT * FROM executor_target_claim ORDER BY target_id'),
      gate: (await readdir(fixture.gateRoot)).sort(),
      witnesses: await witnessFiles(fixture.gateRoot),
      activation: await file(join(fixture.gateRoot, 'activation.json')),
      runner: await file(fixture.runnerConfigPath),
      configs: await runnerConfigFiles(fixture.root),
    }
  }

  /** Each witness's bytes, by name. */
  async function witnessFiles(gate: string) {
    const files: Record<string, string> = {}
    for (const name of (await readdir(join(gate, 'witnesses'))).sort()) {
      files[name] = await readFile(join(gate, 'witnesses', name), 'utf8')
    }
    return files
  }

  /** The runner configurations the command writes beside the earlier one, by name. */
  async function runnerConfigFiles(dir: string) {
    const configs: Record<string, string> = {}
    for (const name of (await readdir(dir)).sort()) {
      if (/^runner-(effects-3|verify)-.*\.json$/.test(name)) {
        // A dangling symlink reads as missing.
        configs[name] = await readFile(join(dir, name), 'utf8').catch(() => '<unreadable>')
      }
    }
    return configs
  }

  async function refusalCode(promise: Promise<unknown>) {
    try {
      await promise
    } catch (error) {
      assert.ok(error instanceof Error, String(error))
      return error.message
    }
    assert.fail('the activation was not refused')
  }

  test(
    'a deployment retained at [::1] activates only once the operator confirms its canonical spelling reaches the same inventory',
    { timeout: 180000 },
    async () => {
      const fixture = await manualFixture({ records: true, retainedIpv6: true })
      try {
        // The upgrade step has bound the retained deployment's own gate, as apply-upgrade does.
        await bindManualClaimLocation(fixture.db.pool, {
          runnerConfigPath: fixture.runnerConfigPath,
          earlierWriterExited: true,
        })
        const earlierOrigin = fixture.runnerConfig.profile.origin
        assert.match(earlierOrigin, /^http:\/\/\[::1\]:/)
        const before = await activationState(fixture)
        assert.strictEqual(await refusalCode(activate(fixture)), 'effects_inventory_unconfirmed')
        assert.strictEqual(
          await refusalCode(
            activate(fixture, { confirmInventory: earlierOrigin.replace('[::1]', 'localhost') }),
          ),
          'effects_inventory_unconfirmed',
          'the confirmation must retype the earlier origin',
        )
        assert.deepEqual(await activationState(fixture), before)
        const result = await activate(fixture, { confirmInventory: earlierOrigin })
        assert.strictEqual(result.outcome, 'activated')
        const stage = (
          await fixture.db.pool.query('SELECT origin FROM executor_deployment WHERE id=$1', [
            result.deploymentId,
          ])
        ).rows[0]
        assert.strictEqual(stage.origin, earlierOrigin.replace('[::1]', '127.0.0.1'))
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'on a rerun, a configuration already written that the runner would refuse, a dangling symlink included, is refused before the switch',
    { timeout: 180000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        // A queued earlier run blocks the switch, so the first run leaves the fence and the configurations.
        const capture = await fixture.seedCapture()
        await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await bind(fixture)
        assert.strictEqual(await refusalCode(activate(fixture)), 'cutover_blocked')
        const fenced = await activationState(fixture)
        const stageId = fenced.cutovers[0].deployment_id as string
        const verifyPath = join(fixture.root, `runner-verify-${stageId}.json`)

        // The right bytes, but a mode the runner refuses to read.
        await chmod(verifyPath, 0o644)
        assert.strictEqual(
          await refusalCode(activate(fixture)),
          'private_manual_runner_configuration_required',
        )
        // Moved away, leaving a symlink to where it was.
        await unlink(verifyPath)
        await symlink(join(fixture.root, 'moved-away.json'), verifyPath)
        assert.strictEqual(
          await refusalCode(activate(fixture)),
          'private_manual_runner_configuration_required',
        )
        assert.strictEqual((await activationState(fixture)).switches.length, 0, 'no switch')
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a target with no claim location bound is refused, changing nothing, until the trusted bind names its gate',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        // The earlier writer has never applied, so nothing has bound its gate.
        const before = await activationState(fixture)
        assert.strictEqual(before.claims.length, 0)
        assert.strictEqual(await refusalCode(activate(fixture)), 'claim_location_unbound')
        assert.deepEqual(await activationState(fixture), before)
        await bind(fixture)
        assert.strictEqual((await activate(fixture)).outcome, 'activated')
      } finally {
        await fixture.dispose()
      }
    },
  )

  /** What the catalog says a role was granted, one key per object, column and privilege. */
  async function grantedPrivileges(fixture: Fixture, role: string) {
    const rows = await fixture.db.pool.query<{ key: string }>(
      `WITH r AS (SELECT oid FROM pg_roles WHERE rolname=$1)
     SELECT CASE c.relkind WHEN 'S' THEN 'sequence' ELSE 'table' END||':'||c.relname||'::'||a.privilege_type AS key
       FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
      WHERE c.relnamespace='public'::regnamespace AND a.grantee=(SELECT oid FROM r)
     UNION
     SELECT 'table:'||c.relname||':'||t.attname||':'||a.privilege_type
       FROM pg_attribute t JOIN pg_class c ON c.oid=t.attrelid CROSS JOIN LATERAL aclexplode(t.attacl) a
      WHERE c.relnamespace='public'::regnamespace AND a.grantee=(SELECT oid FROM r)
     UNION
     SELECT 'schema:'||n.nspname||'::'||a.privilege_type
       FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a
      WHERE n.nspname='public' AND a.grantee=(SELECT oid FROM r)`,
      [role],
    )
    return rows.rows.map((row) => row.key).sort()
  }

  test(
    'the role preflight requires exactly what provisioning grants each role',
    {
      timeout: 120000,
    },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const expected = async (purpose: 'runner' | 'apply') => {
          const keys = new Set<string>()
          for (const required of RUNTIME_PRIVILEGES[purpose]) {
            if (required.ifRelation) {
              const exists = await fixture.db.pool.query('SELECT to_regclass($1) AS relation', [
                `public.${required.ifRelation}`,
              ])
              if (!exists.rows[0].relation) {
                continue
              }
            }
            keys.add(
              `${required.on}:${required.object}:${required.column ?? ''}:${required.privilege}`,
            )
          }
          return [...keys].sort()
        }
        const runner = await expected('runner')
        const apply = await expected('apply')
        assert.deepEqual(runner, await grantedPrivileges(fixture, fixture.runner.name))
        assert.deepEqual(apply, await grantedPrivileges(fixture, fixture.apply.name))
        // Each role holds a privilege the other lacks, so a login in the other's field is refused.
        assert.ok(runner.some((key) => !apply.includes(key)))
        assert.ok(apply.some((key) => !runner.includes(key)))
      } finally {
        await fixture.dispose()
      }
    },
  )
})
