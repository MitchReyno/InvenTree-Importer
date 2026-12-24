import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { CaptureSnapshotDto, ManualPreviewDto, ManualRunDto } from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { transaction } from '#/db/database.ts'
import {
  boundClaimRoot,
  fenceEffectsCutover,
  retainedDeployment,
} from '#/execution/cutover-policy.service.ts'
import { bindManualClaimLocation, switchManualEffectsDeployment } from '#/review/cutover.service.ts'
import { durableExclusive } from '#/execution/ownership.service.ts'
import { STAGE_EFFECTS_BUILD, STAGE_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import { executeManualDispatch } from '#/review/runner/runner.service.ts'
import { inProcessDispatchApply } from './in-process-apply.ts'
import { editMedia } from '#/media/edit.service.ts'
import { mediaService } from '#/media/media.service.ts'
import { manualFixture } from './manual.ts'

type Fixture = Awaited<ReturnType<typeof manualFixture>>

/**
 * A `/2` deployment with retained runs, a second `/3` deployment row for the same target and the
 * trusted steps around a cutover: fence, switch, and the provisioning that replaces the external
 * activation, which runtime never writes.
 */
export async function cutoverFixture(fixture: Fixture) {
  const earlier = (
    await fixture.db.pool.query('SELECT * FROM executor_deployment WHERE id=$1', [
      fixture.runnerConfig.deploymentId,
    ])
  ).rows[0]
  // A new deployment spells its listener canonically, even beside a retained `[::1]` one.
  const stage = {
    id: randomUUID(),
    epoch: randomUUID(),
    origin: `http://127.0.0.1:${new URL(earlier.origin).port}`,
  }
  await fixture.db.pool.query('INSERT INTO executor_deployment VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [
    stage.id,
    stage.epoch,
    earlier.target_id,
    earlier.context_id,
    stage.origin,
    earlier.continuity,
    STAGE_EFFECTS_BUILD,
    STAGE_EFFECTS_CAPABILITY,
  ])
  const cutoverId = randomUUID()

  async function fence() {
    return transaction(fixture.db.pool, (client) =>
      fenceEffectsCutover(client, {
        cutoverId,
        targetId: earlier.target_id,
        deploymentId: stage.id,
        actorId: fixture.identity.actor,
      }),
    )
  }

  /** The trusted switch: bind a retained earlier gate as the claim location if none is, then switch. */
  async function switchDeployment() {
    if (
      !(await boundClaimRoot(fixture.db.pool, earlier.target_id)) &&
      (await retainedDeployment(fixture.db.pool, earlier.id))
    ) {
      await bindManualClaimLocation(fixture.db.pool, {
        runnerConfigPath: fixture.runnerConfigPath,
        earlierWriterExited: true,
      })
    }
    return switchManualEffectsDeployment(fixture.db.pool, { cutoverId })
  }

  /** Marks the earlier deployment as one from before 0065, as the migration records them. */
  async function retain() {
    await fixture.db.pool.query('INSERT INTO executor_retained_deployment VALUES($1)', [earlier.id])
  }

  /** The trusted provisioning step: revoke the earlier activation and enable `/3`. */
  async function provisionStage() {
    const path = join(fixture.gateRoot, 'activation.json')
    await unlink(path)
    await durableExclusive(
      path,
      canonical({
        enabled: true,
        deploymentId: stage.id,
        epoch: stage.epoch,
        targetId: earlier.target_id,
        contextId: earlier.context_id,
        origin: stage.origin,
        continuity: earlier.continuity,
        build: STAGE_EFFECTS_BUILD,
        capability: STAGE_EFFECTS_CAPABILITY,
      }),
    )
  }

  return {
    earlier,
    stage,
    cutoverId,
    fence,
    switchDeployment,
    retain,
    provisionStage,
    activation: async () => readFile(join(fixture.gateRoot, 'activation.json'), 'utf8'),
  }
}

export function approval(preview: ManualPreviewDto) {
  return {
    preparation_id: preview.id,
    expected_plan_sha256: preview.plan_sha256,
    expected_review_fingerprint: preview.review_fingerprint,
    selected_lot_ids: preview.selected_lot_ids,
    expected_target_revision: preview.target_revision,
  }
}

export async function prepared(
  fixture: Fixture,
  batch: CaptureSnapshotDto,
  lotIds: string | string[],
) {
  const scope = {
    expected_batch_revision: batch.revision,
    selected_lot_ids: typeof lotIds === 'string' ? [lotIds] : lotIds,
  }
  const reviewed = await fixture.http(`/batches/${batch.id}/reviews`, scope)
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.value))
  const result = await fixture.http(`/batches/${batch.id}/preparations`, scope)
  assert.equal(result.value.status, 'prepared', JSON.stringify(result.value))
  return result.value.preparation as ManualPreviewDto
}

export async function approved(fixture: Fixture, preview: ManualPreviewDto) {
  const accepted = await fixture.http(`/preparations/${preview.id}/approvals`, approval(preview))
  assert.equal(accepted.status, 200, JSON.stringify(accepted.value))
  return accepted.value.run_id as string
}

export async function run(fixture: Fixture, runId: string): Promise<ManualRunDto> {
  const result = await fixture.http(`/runs/${runId}`)
  assert.equal(result.status, 200, JSON.stringify(result.value))
  return result.value
}

/** Delivers the run's latest dispatch to the given runner configuration, as its scheduler would. */
export async function dispatch(fixture: Fixture, runId: string, config = fixture.runnerConfig) {
  const row = (
    await fixture.db.pool.query(
      'SELECT c.workflow_id,c.payload_bytes FROM manual_dispatch d JOIN command c ON c.id=d.command_id WHERE d.run_id=$1 ORDER BY d.sequence DESC LIMIT 1',
      [runId],
    )
  ).rows[0]
  return executeManualDispatch(
    fixture.runner.pool,
    config,
    row.workflow_id,
    JSON.parse(row.payload_bytes.toString('utf8')),
  )
}

/** A second, independently provisioned gate directory enabling the `/3` deployment. */
export async function stageGate(
  fixture: Fixture,
  cutover: Awaited<ReturnType<typeof cutoverFixture>>,
) {
  const root = join(fixture.root, 'stage-gate')
  await mkdir(join(root, 'witnesses'), { recursive: true, mode: 0o700 })
  await durableExclusive(
    join(root, 'activation.json'),
    canonical({
      enabled: true,
      deploymentId: cutover.stage.id,
      epoch: cutover.stage.epoch,
      targetId: cutover.earlier.target_id,
      contextId: cutover.earlier.context_id,
      origin: cutover.stage.origin,
      continuity: cutover.earlier.continuity,
      build: STAGE_EFFECTS_BUILD,
      capability: STAGE_EFFECTS_CAPABILITY,
    }),
  )
  return root
}

/** Delivers the run's latest dispatch in process, without spawning an apply child. */
export async function dispatchInProcess(
  fixture: Fixture,
  runId: string,
  config = fixture.runnerConfig,
) {
  const row = (
    await fixture.db.pool.query(
      'SELECT c.workflow_id,c.payload_bytes FROM manual_dispatch d JOIN command c ON c.id=d.command_id WHERE d.run_id=$1 ORDER BY d.sequence DESC LIMIT 1',
      [runId],
    )
  ).rows[0]
  return executeManualDispatch(
    fixture.runner.pool,
    config,
    row.workflow_id,
    JSON.parse(row.payload_bytes.toString('utf8')),
    undefined,
    inProcessDispatchApply(fixture),
  )
}

export async function start(fixture: Fixture, runId: string) {
  const started = await fixture.http(`/runs/${runId}/start`, {
    expected_run_revision: (await run(fixture, runId)).revision,
  })
  assert.equal(started.status, 200, JSON.stringify(started.value))
}

export async function recover(fixture: Fixture, runId: string, body: Record<string, string[]>) {
  return fixture.http(`/runs/${runId}/recover`, {
    expected_run_revision: (await run(fixture, runId)).revision,
    ...body,
  })
}

/** Selects one retained original as lot A's stock attachment, seeded ready as the decoder leaves it. */
export async function stockAttachment(fixture: Fixture, batch: CaptureSnapshotDto, lotId: string) {
  const bytes = Buffer.from(`synthetic stock photo ${randomUUID()}`)
  const digest = createHash('sha256').update(bytes).digest()
  const ids = { evidence: randomUUID(), version: randomUUID(), decode: randomUUID() }
  await transaction(fixture.db.pool, async (client) => {
    await fixture.store!.publish(client, bytes)
    await client.query('INSERT INTO media_batch(batch_id) VALUES($1) ON CONFLICT DO NOTHING', [
      batch.id,
    ])
    await client.query(
      'INSERT INTO media_blob(digest,byte_size) VALUES($1,$2) ON CONFLICT DO NOTHING',
      [digest, String(bytes.length)],
    )
    await client.query(
      'INSERT INTO media_evidence(id,batch_id,label,actor_id) VALUES($1,$2,$3,$4)',
      [ids.evidence, batch.id, 'Stock photo', fixture.identity.actor],
    )
    await client.query(
      `INSERT INTO media_version(id,batch_id,evidence_id,kind,blob_digest,media_type,actor_id)
       VALUES($1,$2,$3,'original',$4,'image/png',$5)`,
      [ids.version, batch.id, ids.evidence, digest, fixture.identity.actor],
    )
    await client.query(
      "INSERT INTO media_decode_command(id,batch_id,version_id,build) VALUES($1,$2,$3,'cutover-fixture/1')",
      [ids.decode, batch.id, ids.version],
    )
    await client.query(
      "INSERT INTO media_decode_result(command_id,state,decoder_build) VALUES($1,'ready','cutover-fixture/1')",
      [ids.decode],
    )
  })
  const repository = mediaService(fixture.api.pool, fixture.config, fixture.store!)
  const revision = async () => (await repository.snapshot(batch.id)).revision
  for (const change of [
    { kind: 'link' as const, evidence_id: ids.evidence, subject_id: lotId, linked: true },
    {
      kind: 'select_attachment' as const,
      subject_id: lotId,
      mode: 'selected' as const,
      version_id: ids.version,
      destination: 'lot_attachment' as const,
    },
  ]) {
    await editMedia(fixture.api.pool, fixture.config, batch.id, randomUUID(), {
      expected_revision: await revision(),
      change,
    })
  }
}
