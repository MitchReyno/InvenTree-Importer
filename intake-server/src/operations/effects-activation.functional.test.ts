import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { canonical } from '@invimport/contracts/json'
import { CutoverBlockedError } from '#/execution/cutover.service.ts'
import { ExternalGate } from '#/execution/ownership.service.ts'
import { STAGE_EFFECTS_BUILD, STAGE_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import {
  RUNTIME_PRIVILEGES,
  activateEffectsDeployment,
  EFFECTS_ACTIVATION_ENABLED,
  type EffectsActivationInput,
  type PublicationFiles,
} from '#/operations/effects-activation.service.ts'
import { bindManualClaimLocation, requireVerifyOnlySwitched } from '#/review/cutover.service.ts'
import { readRunnerConfig } from '#/review/runner-config.ts'
import { manualFixture } from '#test/support/manual.ts'
import { PACKAGE_ROOT } from '#test/support/paths.ts'
import { approved, dispatch, prepared, recover, run, start } from '#test/support/effects-cutover.ts'
import { lotSession } from '#test/support/sessions.ts'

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

  const noFence = async (fixture: Fixture) =>
    assert.strictEqual(
      (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_effects_cutover'))
        .rows[0].n,
      0,
      'no fence',
    )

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

  async function settledRun(fixture: Fixture, lot: 'a' | 'b' = 'a') {
    const capture = await fixture.seedCapture()
    const runId = await approved(fixture, await prepared(fixture, capture.batch, capture[lot].id))
    await start(fixture, runId)
    assert.strictEqual((await dispatch(fixture, runId)).state, 'settled_complete')
    return { capture, runId }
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
    'the shipped operator command refuses activation during drain and with retained work before it changes anything',
    {
      timeout: 120000,
    },
    async () => {
      assert.strictEqual(EFFECTS_ACTIVATION_ENABLED, true)
      const fixture = await manualFixture({ records: true })
      try {
        const { capture } = await settledRun(fixture)
        await lotSession(fixture, { batch: capture.batch, packetA: capture.a }, capture.b, {
          state: 'queued',
          profile: {
            id: 'shared-vm-agent/3',
            settingsRevision: '1',
            agent: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
          },
        })
        const otherActor = randomUUID()
        await fixture.db.pool.query(
          "INSERT INTO operator(id,identity_kind,subject_key) VALUES($1,'development',$2)",
          [otherActor, otherActor],
        )
        const before = await activationState(fixture)
        // The public command, as an operator runs it from the workspace root.
        for (const [drain, profile, refusal, actor = fixture.identity.actor] of [
          ['true', 'shared-vm-agent/3', 'effects_activation_during_drain'],
          ['false', 'shared-vm-agent/3', 'effects_activation_before_switch'],
          ['false', 'shared-vm-agent/4', 'vm_agent_drain_incomplete'],
          ['false', 'shared-vm-agent/4', 'vm_agent_drain_incomplete', otherActor],
        ]) {
          const command = await promisify(execFile)(
            'pnpm',
            [
              '--silent',
              'apply:activate-effects',
              `--runner-config=${fixture.runnerConfigPath}`,
              `--actor=${actor}`,
            ],
            {
              cwd: join(PACKAGE_ROOT, '..'),
              env: {
                ...process.env,
                INTAKE_OP_DATABASE_URL: fixture.db.url,
                INTAKE_VM_AGENT_DRAIN: drain,
                INTAKE_PROCESSING_PROFILE: profile,
              },
            },
          ).then(
            () => assert.fail('the shipped command activated'),
            (error: { stdout: string; stderr: string }) => `${error.stdout}${error.stderr}`,
          )
          const lines = command
            .split('\n')
            .filter((line) => line.startsWith('{'))
            .map((line) => JSON.parse(line))
          const refused = lines.find((line) => line.event === 'effects_activation_refused')
          if (refusal === 'vm_agent_drain_incomplete') {
            // The work that remains, and the setting that drains it.
            const { running, queued, held_slots, held_lanes, ...rest } = refused
            assert.deepEqual(rest, {
              event: 'effects_activation_refused',
              code: refusal,
              setting: 'INTAKE_VM_AGENT_DRAIN',
            })
            for (const count of [running, queued, held_slots, held_lanes]) {
              assert.strictEqual(typeof count, 'number')
            }
          } else {
            assert.deepEqual(refused, { event: 'effects_activation_refused', code: refusal })
          }
          assert.ok(!command.includes(fixture.root), 'no configuration path in the output')
          assert.deepEqual(await activationState(fixture), before)
        }
        assert.strictEqual(
          await refusalCode(
            activateEffectsDeployment(fixture.db.pool, activationInput(fixture), {
              enabled: false,
            }),
          ),
          'effects_activation_disabled',
        )
        assert.deepEqual(
          await activationState(fixture),
          before,
          'no fence, switch, gate or file change',
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'enabled, the command fences, switches and replaces the activation in the same gate, leaving the earlier runner verify-only; a rerun changes nothing',
    { timeout: 180000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const { capture, runId } = await settledRun(fixture)
        const earlier = (
          await fixture.db.pool.query('SELECT * FROM executor_deployment WHERE id=$1', [
            fixture.runnerConfig.deploymentId,
          ])
        ).rows[0]
        const runnerBytes = await readFile(fixture.runnerConfigPath, 'utf8')
        const gateEvidence = async () => {
          const names = (await readdir(join(fixture.gateRoot, 'witnesses'))).sort()
          const witnesses: Record<string, string> = {}
          for (const name of names) {
            witnesses[name] = await readFile(join(fixture.gateRoot, 'witnesses', name), 'utf8')
          }
          const claim = await fixture.db.pool.query(
            'SELECT * FROM executor_target_claim WHERE target_id=$1',
            [fixture.identity.target],
          )
          return { witnesses, claim: claim.rows }
        }
        const evidenceBefore = await gateEvidence()
        assert.ok(Object.keys(evidenceBefore.witnesses).length > 0, 'the /2 create left a witness')
        assert.strictEqual(evidenceBefore.claim.length, 1, 'the /2 writer bound the claim location')

        const result = await activate(fixture)
        assert.strictEqual(result.outcome, 'activated')
        assert.deepEqual(result.retiredRunIds, [])
        assert.deepEqual(await gateEvidence(), evidenceBefore, 'witnesses and claim location kept')
        // Beside the earlier runner's configuration, named for the /3 deployment.
        assert.strictEqual(
          result.stageRunnerConfigPath,
          join(fixture.root, `runner-effects-3-${result.deploymentId}.json`),
        )
        assert.strictEqual(
          result.verifyRunnerConfigPath,
          join(fixture.root, `runner-verify-${result.deploymentId}.json`),
        )
        const stage = (
          await fixture.db.pool.query('SELECT * FROM executor_deployment WHERE id=$1', [
            result.deploymentId,
          ])
        ).rows[0]
        assert.strictEqual(stage.build, STAGE_EFFECTS_BUILD)
        assert.strictEqual(stage.capability, STAGE_EFFECTS_CAPABILITY)
        assert.strictEqual(stage.target_id, earlier.target_id)
        assert.strictEqual(stage.context_id, earlier.context_id)
        assert.strictEqual(
          stage.origin,
          earlier.origin,
          'the canonical spelling of the same listener',
        )
        assert.strictEqual(stage.continuity, earlier.continuity)
        const cutover = (
          await fixture.db.pool.query(
            `SELECT c.*,s.switched_at FROM executor_effects_cutover c
           JOIN executor_effects_switch s ON s.cutover_id=c.id WHERE c.target_id=$1`,
            [earlier.target_id],
          )
        ).rows[0]
        assert.strictEqual(cutover?.deployment_id, result.deploymentId, 'fenced and switched')
        assert.strictEqual(cutover.id, result.cutoverId)
        assert.strictEqual(cutover.actor_id, fixture.identity.actor)

        // The activation is replaced in place: the same gate directory, witnesses and claim location.
        assert.strictEqual(
          await readFile(join(fixture.gateRoot, 'activation.json'), 'utf8'),
          canonical({
            enabled: true,
            deploymentId: stage.id,
            epoch: stage.epoch,
            targetId: stage.target_id,
            contextId: stage.context_id,
            origin: stage.origin,
            continuity: stage.continuity,
            build: STAGE_EFFECTS_BUILD,
            capability: STAGE_EFFECTS_CAPABILITY,
          }),
        )
        assert.deepEqual((await readdir(fixture.gateRoot)).sort(), ['activation.json', 'witnesses'])
        assert.strictEqual(
          (await new ExternalGate(fixture.gateRoot).activation()).deploymentId,
          stage.id,
          'a private activation the writer accepts',
        )

        assert.strictEqual(await readFile(fixture.runnerConfigPath, 'utf8'), runnerBytes)
        const verifyConfig = await readRunnerConfig(result.verifyRunnerConfigPath)
        assert.strictEqual(
          canonical(verifyConfig),
          canonical({ ...fixture.runnerConfig, verifyOnly: true }),
        )
        await requireVerifyOnlySwitched(fixture.runner.pool, verifyConfig)
        const stageConfig = await readRunnerConfig(result.stageRunnerConfigPath)
        assert.strictEqual(
          canonical(stageConfig),
          canonical({
            ...fixture.runnerConfig,
            deploymentId: stage.id,
            profile: {
              ...fixture.runnerConfig.profile,
              origin: stage.origin,
              effectsCapability: STAGE_EFFECTS_CAPABILITY,
            },
          }),
        )

        const after = await activationState(fixture)
        const evidenceAfter = await gateEvidence()
        const rerun = await activate(fixture)
        assert.deepEqual(rerun, { ...result, outcome: 'already_active' })
        assert.deepEqual(await activationState(fixture), after, 'a rerun changes nothing')
        assert.deepEqual(await gateEvidence(), evidenceAfter, 'nor any witness byte or the claim')

        // The earlier /2 run keeps its verification through the verify-only runner.
        const settled = await run(fixture, runId)
        const stock = settled.supported_effects!.find((effect) => effect.kind === 'create_stock')!
        assert.strictEqual(stock.recovery_action, 'verify_effect')
        const selected = await recover(fixture, runId, { assessment_keys: [stock.operation_key] })
        assert.strictEqual(selected.status, 200, JSON.stringify(selected.value))
        const writes = (await fixture.fake.records()).filter((r) => r.method !== 'GET').length
        await dispatch(fixture, runId, verifyConfig)
        const verified = await run(fixture, runId)
        assert.strictEqual(
          verified.supported_effects!.find((effect) => effect.kind === 'create_stock')!
            .verification,
          'matches',
        )
        assert.strictEqual(
          (await fixture.fake.records()).filter((r) => r.method !== 'GET').length,
          writes,
          'verification sends only reads',
        )

        // Preparation on the /3 deployment now offers the third effects version.
        const earlierDeploymentId = fixture.config.deploymentId
        fixture.config.deploymentId = stage.id
        try {
          const preview = await prepared(fixture, capture.batch, capture.b.id)
          assert.strictEqual(preview.capability, STAGE_EFFECTS_CAPABILITY)
        } finally {
          fixture.config.deploymentId = earlierDeploymentId
        }
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'enabled, the command refuses, changing nothing, when the /3 origin names another inventory',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        const before = await activationState(fixture)
        const port = Number(new URL(fixture.runnerConfig.profile.origin).port)
        const elsewhere = `http://127.0.0.1:${port === 65535 ? port - 1 : port + 1}`
        assert.strictEqual(
          await refusalCode(activate(fixture, { origin: elsewhere })),
          'cutover_inventory_mismatch',
        )
        assert.deepEqual(await activationState(fixture), before)
      } finally {
        await fixture.dispose()
      }
    },
  )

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
    'enabled, the command refuses, changing nothing, when it doesn’t see the target’s bound gate volume',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        // The /2 writer binds the claim location and leaves a witness for its create.
        await settledRun(fixture)
        const copyGate = async (from: string, to: string, witnesses: boolean) => {
          await mkdir(join(to, 'witnesses'), { recursive: true, mode: 0o700 })
          await copyFile(join(from, 'activation.json'), join(to, 'activation.json'))
          if (witnesses) {
            for (const name of await readdir(join(from, 'witnesses'))) {
              await copyFile(join(from, 'witnesses', name), join(to, 'witnesses', name))
            }
          }
        }
        // Every entry of a gate and its bytes, so a refused invocation is seen to leave it alone.
        const gateFiles = async (gate: string) => {
          const files: Record<string, string> = {}
          for (const name of (await readdir(gate)).sort()) {
            files[name] = name === 'witnesses' ? '<dir>' : await readFile(join(gate, name), 'utf8')
          }
          for (const name of (await readdir(join(gate, 'witnesses'))).sort()) {
            files[`witnesses/${name}`] = await readFile(join(gate, 'witnesses', name), 'utf8')
          }
          return files
        }
        const before = await activationState(fixture)

        // A configuration naming another directory, even a full copy of the gate.
        const copied = join(fixture.root, 'copied-gate')
        await copyGate(fixture.gateRoot, copied, true)
        const elsewhere = join(fixture.root, 'runner-elsewhere.json')
        await writeFile(elsewhere, JSON.stringify({ ...fixture.runnerConfig, gateRoot: copied }), {
          mode: 0o600,
        })
        const copiedBefore = await gateFiles(copied)
        assert.strictEqual(
          await refusalCode(activate(fixture, { runnerConfigPath: elsewhere })),
          'effects_gate_volume_mismatch',
        )
        assert.deepEqual(await gateFiles(copied), copiedBefore, 'the copy is left alone')

        // Another volume at the bound path: the activation is there, the writer's witnesses aren't.
        const real = join(fixture.root, 'real-gate')
        await rename(fixture.gateRoot, real)
        try {
          await copyGate(real, fixture.gateRoot, false)
          const otherBefore = await gateFiles(fixture.gateRoot)
          assert.strictEqual(await refusalCode(activate(fixture)), 'effects_gate_volume_mismatch')
          assert.deepEqual(await gateFiles(fixture.gateRoot), otherBefore, 'the other volume too')
        } finally {
          await rename(fixture.gateRoot, join(fixture.root, 'other-volume'))
          await rename(real, fixture.gateRoot)
        }
        assert.deepEqual(await activationState(fixture), before)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a blocked switch leaves only the fence; a rerun once the earlier run settles activates the same deployment',
    { timeout: 180000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await bind(fixture)
        const before = await activationState(fixture)
        let blocked: unknown
        // At the fence boundary: both configurations are there as the runner reads them, the fence isn't.
        let atFence: { configs: string[]; cutovers: number } | undefined
        const beforeFence = async () => {
          const names = Object.keys(await runnerConfigFiles(fixture.root))
          for (const name of names) {
            await readRunnerConfig(join(fixture.root, name))
          }
          const cutovers = await fixture.db.pool.query('SELECT 1 FROM executor_effects_cutover')
          atFence = { configs: names, cutovers: cutovers.rows.length }
        }
        await activateEffectsDeployment(fixture.db.pool, activationInput(fixture), {
          enabled: true,
          beforeFence,
        }).catch((error: unknown) => {
          blocked = error
        })
        assert.ok(blocked instanceof CutoverBlockedError, String(blocked))
        assert.deepEqual(
          blocked.blockers.map((blocker) => [blocker.runId, blocker.reason]),
          [[runId, 'queued']],
        )
        const fenced = await activationState(fixture)
        assert.strictEqual(
          fenced.cutovers.length,
          1,
          'the fence stays, so no earlier approval races it',
        )
        assert.strictEqual(fenced.deployments.length, before.deployments.length + 1)
        assert.deepEqual(
          atFence,
          {
            configs: [
              `runner-effects-3-${fenced.cutovers[0].deployment_id}.json`,
              `runner-verify-${fenced.cutovers[0].deployment_id}.json`,
            ],
            cutovers: 0,
          },
          'the configurations are written, readable, before the fence',
        )
        assert.deepEqual(Object.keys(fenced.configs), atFence.configs, 'and stay after it')
        assert.deepEqual(
          { ...fenced, cutovers: before.cutovers, deployments: before.deployments, configs: {} },
          before,
          'no switch or gate change',
        )

        await start(fixture, runId)
        assert.strictEqual((await dispatch(fixture, runId)).state, 'settled_complete')
        const result = await activate(fixture)
        assert.strictEqual(result.outcome, 'activated')
        assert.strictEqual(result.cutoverId, fenced.cutovers[0].id)
        assert.strictEqual(result.deploymentId, fenced.cutovers[0].deployment_id)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a configuration directory inside a gate, or one that looks like a gate, is refused before anything is written',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        const before = await activationState(fixture)
        // The writer would read a file in witnesses/ as a corrupt witness and refuse to apply.
        for (const configDir of [fixture.gateRoot, join(fixture.gateRoot, 'witnesses')]) {
          assert.strictEqual(
            await refusalCode(activate(fixture, { configDir })),
            'effects_runner_configuration_directory_refused',
          )
        }
        // Another target's gate this database hasn't registered, recognised by its activation.
        const other = join(fixture.root, 'other-target-gate')
        await mkdir(join(other, 'witnesses'), { recursive: true, mode: 0o700 })
        await writeFile(join(other, 'activation.json'), '{}', { mode: 0o600 })
        const otherGate = async () => ({
          root: (await readdir(other)).sort(),
          witnesses: (await readdir(join(other, 'witnesses'))).sort(),
        })
        for (const configDir of [other, join(other, 'witnesses'), join(fixture.root, 'missing')]) {
          const otherBefore = await otherGate()
          assert.strictEqual(
            await refusalCode(activate(fixture, { configDir })),
            'effects_runner_configuration_directory_refused',
          )
          assert.deepEqual(await otherGate(), otherBefore, 'nothing written in the other gate')
        }
        // A symlinked alias of the gate is the gate.
        const alias = join(fixture.root, 'gate-alias')
        await symlink(fixture.gateRoot, alias)
        assert.strictEqual(
          await refusalCode(activate(fixture, { configDir: alias })),
          'effects_runner_configuration_directory_refused',
        )
        assert.deepEqual(await activationState(fixture), before)
        assert.deepEqual(await readdir(join(other, 'witnesses')), [])
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a read-only configuration directory is refused before the fence',
    {
      timeout: 120000,
    },
    async () => {
      const fixture = await manualFixture({ records: true })
      const configDir = join(fixture.root, 'read-only')
      try {
        await settledRun(fixture)
        await mkdir(configDir, { mode: 0o500 })
        const before = await activationState(fixture)
        assert.strictEqual(
          await refusalCode(activate(fixture, { configDir })),
          'effects_runner_configuration_unwritable',
        )
        assert.deepEqual(await activationState(fixture), before)
        await noFence(fixture)
        assert.deepEqual(await readdir(configDir), [])
      } finally {
        await chmod(configDir, 0o700).catch(() => undefined)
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

  test(
    'a gate configured through a final symlink, which the writer refuses to open, is refused before the fence',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        const alias = join(fixture.root, 'gate-link')
        await symlink(fixture.gateRoot, alias)
        const config = join(fixture.root, 'runner-gate-link.json')
        await writeFile(config, JSON.stringify({ ...fixture.runnerConfig, gateRoot: alias }), {
          mode: 0o600,
        })
        const before = await activationState(fixture)
        assert.strictEqual(
          await refusalCode(activate(fixture, { runnerConfigPath: config })),
          'effects_gate_volume_mismatch',
        )
        assert.deepEqual(await activationState(fixture), before)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a witness the writer would refuse to reconcile, for an intent this database lacks or with other bytes, is refused before the fence',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        const witnesses = join(fixture.gateRoot, 'witnesses')
        const before = await activationState(fixture)
        // From a newer snapshot of the database: a private, well-named witness of an unknown intent.
        const foreign = join(witnesses, `${randomUUID()}.json`)
        await writeFile(foreign, '{}', { mode: 0o600 })
        assert.strictEqual(await refusalCode(activate(fixture)), 'effects_gate_volume_mismatch')
        await noFence(fixture)
        await unlink(foreign)
        assert.deepEqual(await activationState(fixture), before)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a claim location that changes between the checks and the switch is refused inside the switch, recording no switch',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        const code = await refusalCode(
          activate(fixture, {}, undefined, undefined, undefined, async () => {
            // The binding is immutable; only a trigger bypass can change it, as a stand-in for any
            // binding other than the gate the command will publish to.
            await fixture.db.pool.query(
              `ALTER TABLE executor_target_claim DISABLE TRIGGER executor_target_claim_immutable;
             UPDATE executor_target_claim SET claim_root='/elsewhere';
             ALTER TABLE executor_target_claim ENABLE TRIGGER executor_target_claim_immutable`,
            )
          }),
        )
        assert.strictEqual(code, 'claim_location_changed')
        const state = await activationState(fixture)
        assert.strictEqual(state.cutovers.length, 1, 'the fence stays')
        assert.strictEqual(state.switches.length, 0, 'no switch')
        assert.strictEqual(state.retirements.length, 0, 'no retirement')
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a gate disabled after the checks stays disabled: publication refuses a changed predecessor',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        const path = join(fixture.gateRoot, 'activation.json')
        let disabled = ''
        const code = await refusalCode(
          activate(fixture, {}, async () => {
            const current = JSON.parse(await readFile(path, 'utf8'))
            disabled = canonical({ ...current, enabled: false })
            await writeFile(`${path}.next`, disabled, { mode: 0o600 })
            await rename(`${path}.next`, path)
          }),
        )
        assert.strictEqual(code, 'effects_gate_activation_changed')
        assert.strictEqual(await readFile(path, 'utf8'), disabled, 'the disable stands')
        const state = await activationState(fixture)
        assert.deepEqual(state.gate, ['activation.json', 'witnesses'], 'nothing left aside')
        assert.strictEqual(Object.keys(state.configs).length, 2, 'written before the fence')
        assert.strictEqual(state.switches.length, 1, 'the recorded switch is forward-only')
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'publication interrupted after the predecessor is moved aside resumes on a rerun, and a disable written in that gap stands',
    { timeout: 180000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        const path = join(fixture.gateRoot, 'activation.json')
        const earlierBytes = await readFile(path, 'utf8')
        const interrupt = async () => {
          throw new Error('interrupted')
        }
        assert.strictEqual(
          await refusalCode(activate(fixture, {}, undefined, interrupt)),
          'interrupted',
        )
        assert.ok(
          !(await readdir(fixture.gateRoot)).includes('activation.json'),
          'stopped with the predecessor aside',
        )
        const result = await activate(fixture)
        assert.strictEqual(result.outcome, 'activated')
        assert.strictEqual(
          JSON.parse(await readFile(path, 'utf8')).deploymentId,
          result.deploymentId,
          'the rerun published the /3 activation',
        )
        assert.deepEqual((await readdir(fixture.gateRoot)).sort(), ['activation.json', 'witnesses'])
        assert.notStrictEqual(await readFile(path, 'utf8'), earlierBytes)
      } finally {
        await fixture.dispose()
      }

      const disabled = await manualFixture({ records: true })
      try {
        await settledRun(disabled)
        const path = join(disabled.gateRoot, 'activation.json')
        const current = JSON.parse(await readFile(path, 'utf8'))
        const disabledBytes = canonical({ ...current, enabled: false })
        await refusalCode(
          activate(disabled, {}, undefined, async () => {
            throw new Error('interrupted')
          }),
        )
        // The operator disables apply while the gate has no activation.
        await writeFile(path, disabledBytes, { mode: 0o600 })
        assert.strictEqual(await refusalCode(activate(disabled)), 'effects_gate_activation_changed')
        assert.strictEqual(await readFile(path, 'utf8'), disabledBytes, 'the disable stands')
      } finally {
        await disabled.dispose()
      }
    },
  )

  test(
    'a gate alias repointed after the checks is refused, and neither gate is published to',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        // The runner names its gate through a symlinked parent that resolves to the bound gate.
        const link = join(fixture.root, 'gates')
        await symlink(fixture.root, link)
        const aliasConfig = join(fixture.root, 'runner-alias.json')
        await writeFile(
          aliasConfig,
          JSON.stringify({ ...fixture.runnerConfig, gateRoot: join(link, 'gate') }),
          { mode: 0o600 },
        )
        const other = join(fixture.root, 'other')
        await mkdir(join(other, 'gate', 'witnesses'), { recursive: true, mode: 0o700 })
        await copyFile(
          join(fixture.gateRoot, 'activation.json'),
          join(other, 'gate', 'activation.json'),
        )
        for (const name of await readdir(join(fixture.gateRoot, 'witnesses'))) {
          await copyFile(
            join(fixture.gateRoot, 'witnesses', name),
            join(other, 'gate', 'witnesses', name),
          )
        }
        const bound = await readFile(join(fixture.gateRoot, 'activation.json'), 'utf8')
        const code = await refusalCode(
          activate(fixture, { runnerConfigPath: aliasConfig }, async () => {
            await unlink(link)
            await symlink(other, link)
          }),
        )
        assert.strictEqual(code, 'effects_gate_volume_mismatch')
        assert.strictEqual(await readFile(join(fixture.gateRoot, 'activation.json'), 'utf8'), bound)
        assert.strictEqual(await readFile(join(other, 'gate', 'activation.json'), 'utf8'), bound)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a second invocation for the same target refuses while the first holds it',
    {
      timeout: 120000,
    },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        let overlapping = ''
        const result = await activate(fixture, {}, async () => {
          overlapping = await refusalCode(activate(fixture))
        })
        assert.strictEqual(overlapping, 'effects_activation_in_progress')
        assert.strictEqual(result.outcome, 'activated')
        assert.deepEqual((await readdir(fixture.gateRoot)).sort(), ['activation.json', 'witnesses'])
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'when publication and the restore link both fail, the predecessor stays aside and a rerun finishes',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        const path = join(fixture.gateRoot, 'activation.json')
        const earlierBytes = await readFile(path, 'utf8')
        const calls: string[][] = []
        const fault = () => Object.assign(new Error('injected_io_fault'), { code: 'EIO' })
        const publish = async (to: string) => {
          calls.push(['publish', to])
          throw fault()
        }
        const restore = async (from: string, to: string) => {
          calls.push(['link', from, to])
          throw Object.assign(new Error('restore_fault'), { code: 'EIO' })
        }
        assert.strictEqual(
          await refusalCode(
            activate(fixture, {}, undefined, undefined, { publish, link: restore }),
          ),
          'injected_io_fault',
        )
        const stageId = (
          await fixture.db.pool.query('SELECT deployment_id FROM executor_effects_cutover')
        ).rows[0].deployment_id as string
        assert.deepEqual(
          calls,
          [
            ['publish', path],
            ['link', join(fixture.gateRoot, `.activation-${stageId}.previous`), path],
          ],
          'publication is tried, then the predecessor is restored from the aside',
        )
        const names = await readdir(fixture.gateRoot)
        assert.ok(!names.includes('activation.json'), 'nothing was linked')
        const asides = names.filter((name) => name.endsWith('.previous'))
        assert.strictEqual(asides.length, 1, 'the predecessor is kept aside')
        assert.strictEqual(await readFile(join(fixture.gateRoot, asides[0]), 'utf8'), earlierBytes)
        const result = await activate(fixture)
        assert.strictEqual(result.outcome, 'activated')
        assert.deepEqual((await readdir(fixture.gateRoot)).sort(), ['activation.json', 'witnesses'])
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a runner configuration connecting to another database is refused before the fence',
    { timeout: 180000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      const elsewhere = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        // The same deployment, target and gate, but the runner's roles reach another database.
        const config = join(fixture.root, 'runner-other-database.json')
        await writeFile(
          config,
          JSON.stringify({
            ...fixture.runnerConfig,
            runnerDatabaseUrl: elsewhere.runnerConfig.runnerDatabaseUrl,
            applyDatabaseUrl: elsewhere.runnerConfig.applyDatabaseUrl,
          }),
          { mode: 0o600 },
        )
        const before = await activationState(fixture)
        assert.strictEqual(
          await refusalCode(activate(fixture, { runnerConfigPath: config })),
          'effects_runner_database_mismatch',
        )
        assert.deepEqual(await activationState(fixture), before)
      } finally {
        await elsewhere.dispose()
        await fixture.dispose()
      }
    },
  )

  test(
    'an invocation on another database refuses though the target lock is held there by an activation of the configured database',
    { timeout: 180000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      const restored = await manualFixture({ records: true })
      const holder = await fixture.db.pool.connect()
      try {
        await settledRun(fixture)
        // An activation of the configured database holds its target lock.
        await holder.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [
          `bench-effects-activation:${fixture.identity.target}`,
        ])
        const before = await activationState(fixture)
        const restoredBefore = await restored.db.pool.query(
          'SELECT * FROM executor_effects_cutover',
        )
        assert.strictEqual(
          await refusalCode(
            activateEffectsDeployment(restored.db.pool, activationInput(fixture), {
              enabled: true,
            }),
          ),
          'effects_runner_database_mismatch',
        )
        assert.deepEqual(await activationState(fixture), before)
        assert.deepEqual(
          (await restored.db.pool.query('SELECT * FROM executor_effects_cutover')).rows,
          restoredBefore.rows,
        )
      } finally {
        holder.release(true)
        await restored.dispose()
        await fixture.dispose()
      }
    },
  )

  test(
    'a scheduler URL reaching another database is refused before the fence',
    {
      timeout: 180000,
    },
    async () => {
      const fixture = await manualFixture({ records: true })
      const elsewhere = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        const config = join(fixture.root, 'runner-other-scheduler.json')
        await writeFile(
          config,
          JSON.stringify({
            ...fixture.runnerConfig,
            schedulerDatabaseUrl: elsewhere.runnerConfig.schedulerDatabaseUrl,
          }),
          { mode: 0o600 },
        )
        const before = await activationState(fixture)
        assert.strictEqual(
          await refusalCode(activate(fixture, { runnerConfigPath: config })),
          'effects_runner_database_mismatch',
        )
        assert.deepEqual(await activationState(fixture), before)
      } finally {
        await elsewhere.dispose()
        await fixture.dispose()
      }
    },
  )

  test(
    'a witnesses directory the writer would refuse is refused before the fence: symlinked, loose or missing',
    { timeout: 180000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        const witnesses = join(fixture.gateRoot, 'witnesses')
        const noFence = async () =>
          assert.strictEqual(
            (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_effects_cutover'))
              .rows[0].n,
            0,
          )

        await rename(witnesses, join(fixture.root, 'witnesses-real'))
        await symlink(join(fixture.root, 'witnesses-real'), witnesses)
        assert.strictEqual(await refusalCode(activate(fixture)), 'effects_gate_volume_mismatch')
        await noFence()
        await unlink(witnesses)
        await rename(join(fixture.root, 'witnesses-real'), witnesses)

        await chmod(witnesses, 0o755)
        assert.strictEqual(await refusalCode(activate(fixture)), 'effects_gate_volume_mismatch')
        await noFence()
        await chmod(witnesses, 0o700)
      } finally {
        await fixture.dispose()
      }

      // A fresh gate, with nothing sent, missing witnesses/ altogether.
      const fresh = await manualFixture({ records: true })
      try {
        await bind(fresh)
        await rmdir(join(fresh.gateRoot, 'witnesses'))
        assert.strictEqual(await refusalCode(activate(fresh)), 'effects_gate_volume_mismatch')
        assert.strictEqual(
          (await fresh.db.pool.query('SELECT count(*)::int AS n FROM executor_effects_cutover'))
            .rows[0].n,
          0,
        )
      } finally {
        await fresh.dispose()
      }
    },
  )

  test(
    'a partial witness appearing between the checks and the switch is refused inside the switch, recording no switch',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        const code = await refusalCode(
          activate(fixture, {}, undefined, undefined, undefined, async () => {
            // An earlier writer that stopped mid-write leaves a witness the /3 writer would refuse.
            await writeFile(
              join(fixture.gateRoot, 'witnesses', `${randomUUID()}.json`),
              '{"intentI',
              {
                mode: 0o600,
              },
            )
          }),
        )
        assert.strictEqual(code, 'claim_location_witnesses_refused')
        const state = await activationState(fixture)
        assert.strictEqual(state.cutovers.length, 1, 'the fence stays')
        assert.strictEqual(state.switches.length, 0, 'no switch')
        assert.strictEqual(state.retirements.length, 0, 'no retirement')
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a configuration the runner would refuse as too large once written is refused before anything is written',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        // The earlier configuration fits the runner's 16 KiB limit; adding `verifyOnly` doesn't.
        const config = join(fixture.root, 'runner-large.json')
        const write = async (padding: number) => {
          const profile = {
            ...fixture.runnerConfig.profile,
            protectedOrigins: [
              ...fixture.runnerConfig.profile.protectedOrigins,
              `https://protected.example/${'a'.repeat(padding)}`,
            ],
          }
          await writeFile(config, JSON.stringify({ ...fixture.runnerConfig, profile }), {
            mode: 0o600,
          })
          return Buffer.byteLength(JSON.stringify(await readRunnerConfig(config)))
        }
        const target = 16384 - 10
        let padding = 1000
        padding += target - (await write(padding))
        assert.strictEqual(await write(padding), target)
        assert.ok(
          Buffer.byteLength(
            JSON.stringify({ ...(await readRunnerConfig(config)), verifyOnly: true }),
          ) > 16384,
        )
        const before = await activationState(fixture)
        assert.strictEqual(
          await refusalCode(activate(fixture, { runnerConfigPath: config })),
          'effects_runner_configuration_invalid',
        )
        assert.deepEqual(await activationState(fixture), before)
        await noFence(fixture)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a login copied into another role’s field reaches the same database but is refused before anything is written',
    { timeout: 180000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        const { runnerDatabaseUrl, applyDatabaseUrl, schedulerDatabaseUrl } = fixture.runnerConfig
        const before = await activationState(fixture)
        for (const [name, swap] of [
          ['apply as runner', { runnerDatabaseUrl: applyDatabaseUrl }],
          ['runner as apply', { applyDatabaseUrl: runnerDatabaseUrl }],
          ['runner as scheduler', { schedulerDatabaseUrl: runnerDatabaseUrl }],
          ['scheduler as apply', { applyDatabaseUrl: schedulerDatabaseUrl }],
        ] as const) {
          const config = join(fixture.root, 'runner-swapped.json')
          await writeFile(config, JSON.stringify({ ...fixture.runnerConfig, ...swap }), {
            mode: 0o600,
          })
          assert.strictEqual(
            await refusalCode(activate(fixture, { runnerConfigPath: config })),
            'effects_runner_role_mismatch',
            name,
          )
          await unlink(config)
          assert.deepEqual(await activationState(fixture), before, name)
        }
        await noFence(fixture)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a witnesses directory the writer can’t write a witness into is refused before the fence',
    {
      timeout: 120000,
    },
    async () => {
      const fixture = await manualFixture({ records: true })
      const witnesses = join(fixture.gateRoot, 'witnesses')
      try {
        await settledRun(fixture)
        await chmod(witnesses, 0o500)
        const before = await activationState(fixture)
        assert.strictEqual(await refusalCode(activate(fixture)), 'effects_gate_not_writable')
        assert.deepEqual(await activationState(fixture), before)
        await noFence(fixture)
      } finally {
        await chmod(witnesses, 0o700).catch(() => undefined)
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

  test(
    'an apply login missing only the attachment effect insert is refused before anything is written',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        await fixture.db.pool.query(
          `REVOKE INSERT ON executor_attachment_effect FROM ${fixture.apply.name}`,
        )
        const before = await activationState(fixture)
        assert.strictEqual(await refusalCode(activate(fixture)), 'effects_runner_role_mismatch')
        assert.deepEqual(await activationState(fixture), before)
        await noFence(fixture)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a maintenance login in a runtime field is refused before anything is written',
    { timeout: 180000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await settledRun(fixture)
        const before = await activationState(fixture)
        for (const field of ['runnerDatabaseUrl', 'applyDatabaseUrl', 'schedulerDatabaseUrl']) {
          const config = join(fixture.root, 'runner-maintenance.json')
          await writeFile(
            config,
            JSON.stringify({ ...fixture.runnerConfig, [field]: fixture.db.url }),
            {
              mode: 0o600,
            },
          )
          assert.strictEqual(
            await refusalCode(activate(fixture, { runnerConfigPath: config })),
            'effects_runner_role_refused',
            field,
          )
          await unlink(config)
          assert.deepEqual(await activationState(fixture), before, field)
        }
        await noFence(fixture)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a scheduler login with the DBOS schema but none of its tables is refused before anything is written',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      const name = `intake_${randomUUID().replaceAll('-', '')}`
      try {
        await settledRun(fixture)
        const pool = fixture.db.pool
        // The schema a scheduler's first start creates, with the table its every start updates.
        if (!(await pool.query("SELECT to_regnamespace('dbos') AS n")).rows[0].n) {
          await pool.query('CREATE SCHEMA dbos; CREATE TABLE dbos.workflow_status(id text)')
        }
        const password = randomUUID()
        await pool.query(
          `CREATE ROLE ${name} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE;
         GRANT USAGE, CREATE ON SCHEMA dbos TO ${name}`,
        )
        const url = new URL(fixture.db.url)
        url.username = name
        url.password = password
        const config = join(fixture.root, 'runner-rotated-scheduler.json')
        await writeFile(
          config,
          JSON.stringify({ ...fixture.runnerConfig, schedulerDatabaseUrl: url.toString() }),
          { mode: 0o600 },
        )
        const before = await activationState(fixture)
        assert.strictEqual(
          await refusalCode(activate(fixture, { runnerConfigPath: config })),
          'effects_runner_role_mismatch',
        )
        assert.deepEqual(await activationState(fixture), before)
        await noFence(fixture)
      } finally {
        await fixture.db.pool
          .query(`DROP OWNED BY ${name}; DROP ROLE IF EXISTS ${name}`)
          .catch(() => undefined)
        await fixture.dispose()
      }
    },
  )

  test(
    'a scheduler login with USAGE alone on an empty DBOS schema, which it could not migrate, is refused before the fence',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      const name = `intake_${randomUUID().replaceAll('-', '')}`
      try {
        await settledRun(fixture)
        const pool = fixture.db.pool
        // Precreated by an operator, or left by an interrupted first start, without DBOS's tables.
        const password = randomUUID()
        await pool.query(
          `DROP SCHEMA IF EXISTS dbos CASCADE; CREATE SCHEMA dbos;
         CREATE ROLE ${name} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE;
         GRANT USAGE ON SCHEMA dbos TO ${name}`,
        )
        const url = new URL(fixture.db.url)
        url.username = name
        url.password = password
        const config = join(fixture.root, 'runner-empty-dbos.json')
        await writeFile(
          config,
          JSON.stringify({ ...fixture.runnerConfig, schedulerDatabaseUrl: url.toString() }),
          { mode: 0o600 },
        )
        const before = await activationState(fixture)
        assert.strictEqual(
          await refusalCode(activate(fixture, { runnerConfigPath: config })),
          'effects_runner_role_mismatch',
        )
        assert.deepEqual(await activationState(fixture), before)
        await noFence(fixture)
      } finally {
        await fixture.db.pool
          .query(`DROP OWNED BY ${name}; DROP ROLE IF EXISTS ${name}`)
          .catch(() => undefined)
        await fixture.dispose()
      }
    },
  )
})
