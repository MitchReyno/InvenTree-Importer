import { test } from 'node:test'
import assert from 'node:assert/strict'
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
import { CutoverBlockedError } from '#/execution/cutover.ts'
import { ExternalGate } from '#/execution/ownership.ts'
import { STAGE_EFFECTS_BUILD, STAGE_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import {
  activateEffectsDeployment,
  EFFECTS_ACTIVATION_ENABLED,
  type EffectsActivationInput,
  type PublicationFiles,
} from '#/operations/effects-activation.ts'
import { bindManualClaimLocation, requireVerifyOnlySwitched } from '#/review/cutover.ts'
import { readRunnerConfig } from '#/review/runner-config.ts'
import { manualFixture } from '../support/manual.ts'
import { approved, dispatch, prepared, recover, run, start } from '../support/effects-cutover.ts'

type Fixture = Awaited<ReturnType<typeof manualFixture>>

const OUTPUTS = { stage: 'runner-effects-3.json', verify: 'runner-verify.json' }

function activationInput(
  fixture: Fixture,
  overrides: Partial<EffectsActivationInput> = {},
): EffectsActivationInput {
  return {
    runnerConfigPath: fixture.runnerConfigPath,
    stageRunnerConfigPath: join(fixture.root, OUTPUTS.stage),
    verifyRunnerConfigPath: join(fixture.root, OUTPUTS.verify),
    actorId: fixture.identity.actor,
    ...overrides,
  }
}

const activate = (
  fixture: Fixture,
  overrides: Partial<EffectsActivationInput> = {},
  beforePublish?: () => Promise<void>,
  afterPredecessorAside?: () => Promise<void>,
  publicationFiles?: Partial<PublicationFiles>,
) =>
  activateEffectsDeployment(fixture.db.pool, activationInput(fixture, overrides), {
    enabled: true,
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
    witnesses: (await readdir(join(fixture.gateRoot, 'witnesses'))).sort(),
    activation: await file(join(fixture.gateRoot, 'activation.json')),
    runner: await file(fixture.runnerConfigPath),
    stageRunner: await file(join(fixture.root, OUTPUTS.stage)),
    verifyRunner: await file(join(fixture.root, OUTPUTS.verify)),
  }
}

async function settledRun(fixture: Fixture, lot: 'a' | 'b' = 'a') {
  const capture = await fixture.seedCapture()
  const runId = await approved(fixture, await prepared(fixture, capture.batch, capture[lot].id))
  await start(fixture, runId)
  assert.equal((await dispatch(fixture, runId)).state, 'settled_complete')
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
  'as shipped, the operator command refuses before it changes anything',
  {
    timeout: 120000,
  },
  async () => {
    assert.equal(EFFECTS_ACTIVATION_ENABLED, false, 'shipped disabled until the switch-on build')
    const fixture = await manualFixture({ records: true })
    try {
      await settledRun(fixture)
      const before = await activationState(fixture)
      const command = await promisify(execFile)(
        process.execPath,
        [
          '--import',
          'tsx',
          'src/operations/effects-activation-main.ts',
          `--runner-config=${fixture.runnerConfigPath}`,
          `--stage-runner-config=${join(fixture.root, OUTPUTS.stage)}`,
          `--verify-runner-config=${join(fixture.root, OUTPUTS.verify)}`,
          `--actor=${fixture.identity.actor}`,
        ],
        { env: { ...process.env, INTAKE_OP_DATABASE_URL: fixture.db.url } },
      ).then(
        () => assert.fail('the shipped command activated'),
        (error: { stdout: string; stderr: string }) => `${error.stdout}${error.stderr}`,
      )
      assert.equal(
        command.trim(),
        '{"event":"effects_activation_refused","code":"effects_activation_disabled"}',
      )
      assert.ok(!command.includes(fixture.root), 'no configuration path in the output')
      assert.equal(
        await refusalCode(
          activateEffectsDeployment(fixture.db.pool, activationInput(fixture), {
            enabled: EFFECTS_ACTIVATION_ENABLED,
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
      assert.equal(evidenceBefore.claim.length, 1, 'the /2 writer bound the claim location')

      const result = await activate(fixture)
      assert.equal(result.outcome, 'activated')
      assert.deepEqual(result.retiredRunIds, [])
      assert.deepEqual(await gateEvidence(), evidenceBefore, 'witnesses and claim location kept')
      const stage = (
        await fixture.db.pool.query('SELECT * FROM executor_deployment WHERE id=$1', [
          result.deploymentId,
        ])
      ).rows[0]
      assert.equal(stage.build, STAGE_EFFECTS_BUILD)
      assert.equal(stage.capability, STAGE_EFFECTS_CAPABILITY)
      assert.equal(stage.target_id, earlier.target_id)
      assert.equal(stage.context_id, earlier.context_id)
      assert.equal(stage.origin, earlier.origin, 'the canonical spelling of the same listener')
      assert.equal(stage.continuity, earlier.continuity)
      const cutover = (
        await fixture.db.pool.query(
          `SELECT c.*,s.switched_at FROM executor_effects_cutover c
           JOIN executor_effects_switch s ON s.cutover_id=c.id WHERE c.target_id=$1`,
          [earlier.target_id],
        )
      ).rows[0]
      assert.equal(cutover?.deployment_id, result.deploymentId, 'fenced and switched')
      assert.equal(cutover.id, result.cutoverId)
      assert.equal(cutover.actor_id, fixture.identity.actor)

      // The activation is replaced in place: the same gate directory, witnesses and claim location.
      assert.equal(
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
      assert.equal(
        (await new ExternalGate(fixture.gateRoot).activation()).deploymentId,
        stage.id,
        'a private activation the writer accepts',
      )

      assert.equal(await readFile(fixture.runnerConfigPath, 'utf8'), runnerBytes)
      const verifyConfig = await readRunnerConfig(join(fixture.root, OUTPUTS.verify))
      assert.equal(
        canonical(verifyConfig),
        canonical({ ...fixture.runnerConfig, verifyOnly: true }),
      )
      await requireVerifyOnlySwitched(fixture.runner.pool, verifyConfig)
      const stageConfig = await readRunnerConfig(join(fixture.root, OUTPUTS.stage))
      assert.equal(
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
      assert.equal(stock.recovery_action, 'verify_effect')
      const selected = await recover(fixture, runId, { assessment_keys: [stock.operation_key] })
      assert.equal(selected.status, 200, JSON.stringify(selected.value))
      const writes = (await fixture.fake.records()).filter((r) => r.method !== 'GET').length
      await dispatch(fixture, runId, verifyConfig)
      const verified = await run(fixture, runId)
      assert.equal(
        verified.supported_effects!.find((effect) => effect.kind === 'create_stock')!.verification,
        'matches',
      )
      assert.equal(
        (await fixture.fake.records()).filter((r) => r.method !== 'GET').length,
        writes,
        'verification sends only reads',
      )

      // Preparation on the /3 deployment now offers the third effects version.
      const earlierDeploymentId = fixture.config.deploymentId
      fixture.config.deploymentId = stage.id
      try {
        const preview = await prepared(fixture, capture.batch, capture.b.id)
        assert.equal(preview.capability, STAGE_EFFECTS_CAPABILITY)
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
      assert.equal(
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
      assert.equal(await refusalCode(activate(fixture)), 'effects_inventory_unconfirmed')
      assert.equal(
        await refusalCode(
          activate(fixture, { confirmInventory: earlierOrigin.replace('[::1]', 'localhost') }),
        ),
        'effects_inventory_unconfirmed',
        'the confirmation must retype the earlier origin',
      )
      assert.deepEqual(await activationState(fixture), before)
      const result = await activate(fixture, { confirmInventory: earlierOrigin })
      assert.equal(result.outcome, 'activated')
      const stage = (
        await fixture.db.pool.query('SELECT origin FROM executor_deployment WHERE id=$1', [
          result.deploymentId,
        ])
      ).rows[0]
      assert.equal(stage.origin, earlierOrigin.replace('[::1]', '127.0.0.1'))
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
      const before = await activationState(fixture)

      // A configuration naming another directory, even a full copy of the gate.
      const copied = join(fixture.root, 'copied-gate')
      await copyGate(fixture.gateRoot, copied, true)
      const elsewhere = join(fixture.root, 'runner-elsewhere.json')
      await writeFile(elsewhere, JSON.stringify({ ...fixture.runnerConfig, gateRoot: copied }), {
        mode: 0o600,
      })
      assert.equal(
        await refusalCode(activate(fixture, { runnerConfigPath: elsewhere })),
        'effects_gate_volume_mismatch',
      )

      // Another volume at the bound path: the activation is there, the writer's witnesses aren't.
      const real = join(fixture.root, 'real-gate')
      await rename(fixture.gateRoot, real)
      try {
        await copyGate(real, fixture.gateRoot, false)
        assert.equal(await refusalCode(activate(fixture)), 'effects_gate_volume_mismatch')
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
      const before = await activationState(fixture)
      let blocked: unknown
      await activate(fixture).catch((error: unknown) => {
        blocked = error
      })
      assert.ok(blocked instanceof CutoverBlockedError, String(blocked))
      assert.deepEqual(
        blocked.blockers.map((blocker) => [blocker.runId, blocker.reason]),
        [[runId, 'queued']],
      )
      const fenced = await activationState(fixture)
      assert.equal(fenced.cutovers.length, 1, 'the fence stays, so no earlier approval races it')
      assert.equal(fenced.deployments.length, before.deployments.length + 1)
      assert.deepEqual(
        { ...fenced, cutovers: before.cutovers, deployments: before.deployments },
        before,
        'no switch, gate or configuration change',
      )

      await start(fixture, runId)
      assert.equal((await dispatch(fixture, runId)).state, 'settled_complete')
      const result = await activate(fixture)
      assert.equal(result.outcome, 'activated')
      assert.equal(result.cutoverId, fenced.cutovers[0].id)
      assert.equal(result.deploymentId, fenced.cutovers[0].deployment_id)
    } finally {
      await fixture.dispose()
    }
  },
)

test(
  'output destinations inside the gate or aliasing each other, and an existing output the runner would refuse, are refused before the fence',
  { timeout: 120000 },
  async () => {
    const fixture = await manualFixture({ records: true })
    try {
      await settledRun(fixture)
      const before = await activationState(fixture)
      // The writer would read a file in witnesses/ as a corrupt witness and refuse to apply.
      assert.equal(
        await refusalCode(
          activate(fixture, {
            stageRunnerConfigPath: join(fixture.gateRoot, 'witnesses', OUTPUTS.stage),
          }),
        ),
        'effects_runner_configuration_path_refused',
      )
      const alias = join(fixture.root, 'alias')
      await symlink(fixture.root, alias)
      assert.equal(
        await refusalCode(
          activate(fixture, { verifyRunnerConfigPath: join(alias, OUTPUTS.stage) }),
        ),
        'effects_runner_configuration_path_refused',
        'two spellings of one file',
      )
      assert.deepEqual(await activationState(fixture), before)

      // The right bytes, but a mode the runner refuses to read.
      const verifyPath = join(fixture.root, OUTPUTS.verify)
      await writeFile(verifyPath, JSON.stringify({ ...fixture.runnerConfig, verifyOnly: true }), {
        mode: 0o644,
      })
      const loose = await activationState(fixture)
      assert.equal(
        await refusalCode(activate(fixture)),
        'private_manual_runner_configuration_required',
      )
      assert.deepEqual(await activationState(fixture), loose)
      assert.equal(loose.cutovers.length, 0, 'no fence')
      assert.equal(loose.switches.length, 0, 'no switch')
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
      assert.equal(code, 'effects_gate_activation_changed')
      assert.equal(await readFile(path, 'utf8'), disabled, 'the disable stands')
      const state = await activationState(fixture)
      assert.deepEqual(state.gate, ['activation.json', 'witnesses'], 'nothing left aside')
      assert.equal(state.stageRunner, null)
      assert.equal(state.verifyRunner, null)
      assert.equal(state.switches.length, 1, 'the recorded switch is forward-only')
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
      assert.equal(await refusalCode(activate(fixture, {}, undefined, interrupt)), 'interrupted')
      assert.ok(
        !(await readdir(fixture.gateRoot)).includes('activation.json'),
        'stopped with the predecessor aside',
      )
      const result = await activate(fixture)
      assert.equal(result.outcome, 'activated')
      assert.equal(
        JSON.parse(await readFile(path, 'utf8')).deploymentId,
        result.deploymentId,
        'the rerun published the /3 activation',
      )
      assert.deepEqual((await readdir(fixture.gateRoot)).sort(), ['activation.json', 'witnesses'])
      assert.notEqual(await readFile(path, 'utf8'), earlierBytes)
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
      assert.equal(await refusalCode(activate(disabled)), 'effects_gate_activation_changed')
      assert.equal(await readFile(path, 'utf8'), disabledBytes, 'the disable stands')
      assert.equal((await activationState(disabled)).stageRunner, null)
    } finally {
      await disabled.dispose()
    }
  },
)

test(
  'a dangling symlink at an output destination is refused before the fence',
  {
    timeout: 120000,
  },
  async () => {
    const fixture = await manualFixture({ records: true })
    try {
      await settledRun(fixture)
      await symlink(join(fixture.root, 'moved-away.json'), join(fixture.root, OUTPUTS.verify))
      const before = await activationState(fixture)
      assert.equal(
        await refusalCode(activate(fixture)),
        'private_manual_runner_configuration_required',
      )
      assert.deepEqual(await activationState(fixture), before)
      assert.equal(before.cutovers.length, 0)
      assert.equal(before.switches.length, 0)
    } finally {
      await fixture.dispose()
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
      assert.equal(code, 'effects_gate_volume_mismatch')
      assert.equal(await readFile(join(fixture.gateRoot, 'activation.json'), 'utf8'), bound)
      assert.equal(await readFile(join(other, 'gate', 'activation.json'), 'utf8'), bound)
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
      assert.equal(overlapping, 'effects_activation_in_progress')
      assert.equal(result.outcome, 'activated')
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
      const fault = async () => {
        throw Object.assign(new Error('injected_io_fault'), { code: 'EIO' })
      }
      assert.equal(
        await refusalCode(
          activate(fixture, {}, undefined, undefined, { publish: fault, link: fault }),
        ),
        'injected_io_fault',
      )
      const names = await readdir(fixture.gateRoot)
      assert.ok(!names.includes('activation.json'), 'nothing was linked')
      const asides = names.filter((name) => name.endsWith('.previous'))
      assert.equal(asides.length, 1, 'the predecessor is kept aside')
      assert.equal(await readFile(join(fixture.gateRoot, asides[0]), 'utf8'), earlierBytes)
      const result = await activate(fixture)
      assert.equal(result.outcome, 'activated')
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
      assert.equal(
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
  'output names differing only in case are refused before the fence',
  {
    timeout: 120000,
  },
  async () => {
    const fixture = await manualFixture({ records: true })
    try {
      await settledRun(fixture)
      const before = await activationState(fixture)
      assert.equal(
        await refusalCode(
          activate(fixture, {
            stageRunnerConfigPath: join(fixture.root, 'Runner-Effects.json'),
            verifyRunnerConfigPath: join(fixture.root, 'runner-effects.json'),
          }),
        ),
        'effects_runner_configuration_path_refused',
      )
      assert.deepEqual(await activationState(fixture), before)
    } finally {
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
      const restoredBefore = await restored.db.pool.query('SELECT * FROM executor_effects_cutover')
      assert.equal(
        await refusalCode(
          activateEffectsDeployment(restored.db.pool, activationInput(fixture), { enabled: true }),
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
      assert.equal(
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
        assert.equal(
          (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_effects_cutover'))
            .rows[0].n,
          0,
        )

      await rename(witnesses, join(fixture.root, 'witnesses-real'))
      await symlink(join(fixture.root, 'witnesses-real'), witnesses)
      assert.equal(await refusalCode(activate(fixture)), 'effects_gate_volume_mismatch')
      await noFence()
      await unlink(witnesses)
      await rename(join(fixture.root, 'witnesses-real'), witnesses)

      await chmod(witnesses, 0o755)
      assert.equal(await refusalCode(activate(fixture)), 'effects_gate_volume_mismatch')
      await noFence()
      await chmod(witnesses, 0o700)
    } finally {
      await fixture.dispose()
    }

    // A fresh gate, with nothing sent, missing witnesses/ altogether.
    const fresh = await manualFixture({ records: true })
    try {
      await rmdir(join(fresh.gateRoot, 'witnesses'))
      assert.equal(await refusalCode(activate(fresh)), 'effects_gate_volume_mismatch')
      assert.equal(
        (await fresh.db.pool.query('SELECT count(*)::int AS n FROM executor_effects_cutover'))
          .rows[0].n,
        0,
      )
    } finally {
      await fresh.dispose()
    }
  },
)
