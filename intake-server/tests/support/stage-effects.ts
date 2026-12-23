import { createHash, randomUUID } from 'node:crypto'
import { transaction } from '#/db/database.ts'
import { reserveApprovedStock, snapshot } from '#/execution/authority.service.ts'
import { executeRun, type ApplyDependencies } from '#/execution/apply.service.ts'
import { ExternalGate, WriterConnection } from '#/execution/ownership.service.ts'
import { MEDIA_CAPABILITY, type MediaPlanEvidence } from '#/execution/media-plan.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { selectSupportedRecovery } from '#/execution/effects/effects-recovery.service.ts'
import type { SupportedRecoveryKind } from '#/execution/schema.ts'
import { supportedStates } from '#/execution/effects/effects-state.service.ts'
import { decodeEffectsPlan, type EffectsStockOperation } from '#/execution/effects/effects-plan.ts'
import {
  buildStageEffectsPlan,
  type StageEffectsPlanInput,
} from '#/execution/effects/stage-effects-plan.ts'
import type { TargetProfile } from '#/inventory/transport.ts'
import { manualFixture } from './manual.ts'

type EffectsCapability = NonNullable<TargetProfile['effectsCapability']>

/** A ready original version of the batch, seeded by the migration owner as the decoder leaves it. */
export async function seedReadyVersion(
  fixture: Awaited<ReturnType<typeof manualFixture>>,
  batchId: string,
  mediaType: MediaPlanEvidence['mediaType'],
  bytes: Buffer,
  label = 'Stage effect evidence',
): Promise<MediaPlanEvidence> {
  const ids = { evidence: randomUUID(), version: randomUUID(), decode: randomUUID() }
  const digest = createHash('sha256').update(bytes).digest()
  await transaction(fixture.db.pool, async (client) => {
    await fixture.store!.publish(client, bytes)
    await client.query('INSERT INTO media_batch(batch_id) VALUES($1) ON CONFLICT DO NOTHING', [
      batchId,
    ])
    await client.query(
      'INSERT INTO media_blob(digest,byte_size) VALUES($1,$2) ON CONFLICT DO NOTHING',
      [digest, String(bytes.length)],
    )
    await client.query(
      'INSERT INTO media_evidence(id,batch_id,label,actor_id) VALUES($1,$2,$3,$4)',
      [ids.evidence, batchId, label, fixture.identity.actor],
    )
    await client.query(
      `INSERT INTO media_version(id,batch_id,evidence_id,kind,blob_digest,media_type,actor_id)
       VALUES($1,$2,$3,'original',$4,$5,$6)`,
      [ids.version, batchId, ids.evidence, digest, mediaType, fixture.identity.actor],
    )
    await client.query(
      "INSERT INTO media_decode_command(id,batch_id,version_id,build) VALUES($1,$2,$3,'stage-effects-fixture/1')",
      [ids.decode, batchId, ids.version],
    )
    await client.query(
      "INSERT INTO media_decode_result(command_id,state,decoder_build) VALUES($1,'ready','stage-effects-fixture/1')",
      [ids.decode],
    )
  })
  return {
    versionId: ids.version,
    evidenceId: ids.evidence,
    blobDigest: digest.toString('hex'),
    byteSize: String(bytes.length),
    mediaType,
    kind: 'original',
    originalVersionId: ids.version,
    originalDigest: digest.toString('hex'),
    recipeDigest: null,
  }
}

/**
 * Builds and reserves `bench-effects-plan/3` plans directly, without Review material, against the
 * owned fake. The deployment is `/3` with `owned-fake-media/1`; `runnerCapability` lets a test
 * run the same run under a runner holding an earlier effects capability.
 */
export async function stageEffectsFixture() {
  const fixture = await manualFixture({ media: true, stage: true })
  try {
    const capture = await fixture.seedCapture()
    const batch = capture.batch
    const source = (
      await fixture.db.pool.query<{ source_id: string; original_key: string }>(
        `SELECT s.source_id,s.original_key FROM executor_source s
         JOIN capture_batch b ON b.source_id=s.source_id WHERE b.id=$1`,
        [batch.id],
      )
    ).rows[0]
    const deployment = (
      await fixture.db.pool.query(
        'SELECT id,epoch,target_id,context_id,continuity FROM executor_deployment WHERE id=$1',
        [fixture.runnerConfig.deploymentId],
      )
    ).rows[0]

    const seedVersion = (
      mediaType: MediaPlanEvidence['mediaType'],
      bytes: Buffer,
      label = 'Stage effect evidence',
    ) => seedReadyVersion(fixture, batch.id, mediaType, bytes, label)

    /** One stock line for a lot of the seeded batch, on an existing Part and location. */
    function stock(
      lot: 'a' | 'b',
      fields: Partial<EffectsStockOperation> = {},
    ): EffectsStockOperation {
      const seeded = capture[lot]
      return {
        operationKey: seeded.id,
        contributionKey: seeded.contribution_key,
        part: '144',
        partOperationKey: null,
        location: '43',
        locationOperationKey: null,
        quantity: lot === 'a' ? '17' : '23',
        barcode: contributionBarcode(source.original_key, seeded.contribution_key),
        ...fields,
      }
    }

    function input(fields: Partial<StageEffectsPlanInput>): StageEffectsPlanInput {
      return {
        deploymentId: deployment.id,
        targetId: deployment.target_id,
        contextId: deployment.context_id,
        epoch: deployment.epoch,
        continuity: deployment.continuity,
        sourceId: source.source_id,
        originalSourceKey: source.original_key,
        mediaConfigured: true,
        mediaInputsDigest: 'e'.repeat(64),
        parts: [],
        partAttachments: [],
        locations: [],
        companies: [],
        operations: [stock('a')],
        evidence: [],
        attachments: [],
        partImages: [],
        gapsFills: [],
        ...fields,
      }
    }

    async function reserve(fields: Partial<StageEffectsPlanInput>) {
      const built = buildStageEffectsPlan(input(fields))
      const runId = randomUUID()
      await transaction(fixture.db.pool, (client) =>
        reserveApprovedStock(client, {
          approvalId: randomUUID(),
          preparationId: randomUUID(),
          runId,
          commandId: randomUUID(),
          actorId: fixture.identity.actor,
          bytes: built.bytes,
          digest: built.digest,
        }),
      )
      return { runId, plan: built.plan }
    }

    /** Applies in process under the apply role, as the physical child does, with explicit claims. */
    async function apply(
      runId: string,
      options: {
        recoveryIds?: string[]
        checkpoint?: ApplyDependencies['checkpoint']
        /** The supervisor's stop signal, which makes the next health check refuse to send. */
        stopped?: () => boolean
        runnerCapability?: EffectsCapability
      } = {},
    ) {
      const gate = new ExternalGate(fixture.gateRoot)
      const claim = await gate.claim()
      const writer = new WriterConnection(fixture.apply.url)
      const profile: TargetProfile = {
        ...fixture.runnerConfig.profile,
        attachmentCapability: MEDIA_CAPABILITY,
        effectsCapability:
          options.runnerCapability ?? fixture.runnerConfig.profile.effectsCapability,
      }
      try {
        await writer.acquire(deployment.id)
        return await executeRun(
          {
            pool: fixture.apply.pool,
            writer,
            gate,
            claimToken: claim.token,
            profile,
            stopped: options.stopped ?? (() => false),
            mediaStore: fixture.store,
            checkpoint: options.checkpoint,
          },
          runId,
          options.recoveryIds ?? [],
        )
      } finally {
        await writer.close()
        await claim.releaseAfterReap()
      }
    }

    async function recover(runId: string, key: string, kind: SupportedRecoveryKind) {
      return transaction(fixture.db.pool, (client) =>
        selectSupportedRecovery(client, runId, key, fixture.identity.actor, kind),
      )
    }

    async function states(runId: string) {
      const approval = (
        await fixture.db.pool.query(
          `SELECT a.plan_bytes,a.plan_digest FROM executor_run r
           JOIN executor_approval a ON a.id=r.approval_id WHERE r.id=$1`,
          [runId],
        )
      ).rows[0]
      const plan = decodeEffectsPlan(approval.plan_bytes, approval.plan_digest)
      return supportedStates(fixture.db.pool, runId, plan)
    }

    async function requests(method?: string, path?: string) {
      return (await fixture.fake.records()).filter(
        (record) =>
          (method === undefined || record.method === method) &&
          (path === undefined || record.path === path),
      )
    }

    return {
      fixture,
      capture,
      seedVersion,
      stock,
      input,
      reserve,
      apply,
      recover,
      states,
      requests,
      snapshot: (runId: string) => snapshot(fixture.db.pool, runId),
      dispose: () => fixture.dispose(),
    }
  } catch (error) {
    await fixture.dispose()
    throw error
  }
}
