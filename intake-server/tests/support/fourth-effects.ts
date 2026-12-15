import { createHash, randomUUID } from 'node:crypto'

import { transaction } from '#/db/database.ts'
import { executeRun, type ApplyDependencies } from '#/execution/apply.service.ts'
import { reserveApprovedStock, snapshot } from '#/execution/authority.service.ts'
import { decodeEffectsPlan, type EffectsStockOperation } from '#/execution/effects/effects-plan.ts'
import { selectSupportedRecovery } from '#/execution/effects/effects-recovery.service.ts'
import { supportedStates } from '#/execution/effects/effects-state.service.ts'
import {
  buildFourthEffectsPlan,
  type StageEffectsPlanInput,
} from '#/execution/effects/stage-effects-plan.ts'
import type { AttachmentOperation, MediaPlanEvidence } from '#/execution/media-plan.ts'
import { ExternalGate, WriterConnection } from '#/execution/ownership.service.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import type { SupportedRecoveryKind } from '#/execution/schema.ts'
import type { TargetProfile } from '#/inventory/transport.ts'

import { manualFixture } from './manual.ts'
import { seedReadyVersion } from './stage-effects.ts'

/** InvenTree stores a barcode as the MD5 of its data (`barcode_scan_miss.json`). */
export function keyHash(data: string) {
  return createHash('md5').update(data).digest('hex')
}

/**
 * Builds and reserves `bench-effects-plan/4` plans directly against the owned fake answering as
 * InvenTree 1.5.0, and applies them in process as the runner's child does. Each fixture is a
 * fresh target, since the `0065` indexes bind one owned listener to one target.
 */
export async function fourthEffectsFixture() {
  const fixture = await manualFixture({ media: true, fourth: true })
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
    await fixture.fake.seedMatch({ parts: [{ pk: 144, name: 'RES-0144', image: null }] })

    const seedVersion = (
      mediaType: MediaPlanEvidence['mediaType'],
      bytes: Buffer,
      label?: string,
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

    /** A stock attachment of `version` on lot `lot`'s stock line. */
    function attachment(lot: 'a' | 'b', version: MediaPlanEvidence): AttachmentOperation {
      return {
        ...version,
        artifactKey: randomUUID(),
        stockOperationKey: capture[lot].id,
        destination: 'stock_attachment',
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

    async function reserve(fields: Partial<StageEffectsPlanInput> = {}) {
      const built = buildFourthEffectsPlan(input(fields), 'owned-fake-effects/4')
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

    /** Applies in process under the apply role, with explicit claims, as the physical child does. */
    async function apply(
      runId: string,
      options: {
        recoveryIds?: string[]
        checkpoint?: ApplyDependencies['checkpoint']
        /** The supervisor's stop signal, which makes the next health check refuse to send. */
        stopped?: () => boolean
      } = {},
    ) {
      const gate = new ExternalGate(fixture.gateRoot)
      const claim = await gate.claim()
      const writer = new WriterConnection(fixture.apply.url)
      const profile: TargetProfile = { ...fixture.runnerConfig.profile }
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
      source,
      seedVersion,
      stock,
      attachment,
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

export type FourthEffects = Awaited<ReturnType<typeof fourthEffectsFixture>>
