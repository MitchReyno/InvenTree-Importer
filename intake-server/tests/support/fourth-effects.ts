import { createHash, randomUUID } from 'node:crypto'
import { transaction } from '#/db/database.ts'
import { reserveApprovedStock, snapshot } from '#/execution/authority.service.ts'
import type { AttachmentOperation, MediaPlanEvidence } from '#/execution/media-plan.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import {
  selectSupportedRecovery,
  type RecoverySelection,
} from '#/execution/effects/effects-recovery.service.ts'
import { supportedStates } from '#/execution/effects/effects-state.service.ts'
import { decodeEffectsPlan, type EffectsStockOperation } from '#/execution/effects/effects-plan.ts'
import {
  buildRealServerPlan,
  type StageEffectsPlanInput,
} from '#/execution/effects/stage-effects-plan.ts'
import { applyInProcess, type InProcessApply } from './in-process-apply.ts'
import { takeFormedTemplate } from './formed-batch-template.ts'
import { manualFixture } from './manual.ts'
import { seedReadyVersion } from './ready-version.ts'

/** InvenTree stores a barcode as the MD5 of its data (`barcode_scan_miss.json`). */
export function keyHash(data: string) {
  return createHash('md5').update(data).digest('hex')
}

/**
 * This process's sealed database for the version: the seeded batch, before any run. Seeding it takes
 * about half of a short case, so each fixture clones it instead.
 */
async function sealedBatch(version: 4 | 5) {
  const { source } = await takeFormedTemplate(`effects/${version}`, async (databaseName) => {
    const fixture = await manualFixture(optionsFor(version))
    try {
      return { source: await fixture.seal(databaseName, await fixture.seedCapture()) }
    } catch (error) {
      await fixture.dispose().catch((cleanup: unknown) => {
        throw new AggregateError([error, cleanup], 'effects_batch_seal_failed')
      })
      throw error
    }
  })
  return source
}

function optionsFor(version: 4 | 5) {
  return { media: true, fourth: version === 4 }
}

/**
 * Builds and reserves plans of one real-server version directly against the owned fake answering
 * as InvenTree 1.5.0, and applies them in process as the runner's child does. Each fixture is a
 * database of its own with its own fake, cloned from one seeded batch, so IDs repeat between them.
 */
async function realServerFixture(version: 4 | 5) {
  const fixture = await manualFixture({
    ...optionsFor(version),
    source: await sealedBatch(version),
  })
  try {
    const capture = fixture.clonedCapture()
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
        ...(version === 5 ? { details: {}, tags: [] } : {}),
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
      const built = buildRealServerPlan(input(fields), `owned-fake-effects/${version}`)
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

    /** Applies in process, as the physical child does. */
    function apply(runId: string, options: InProcessApply = {}) {
      return applyInProcess(fixture, runId, options)
    }

    async function recover(runId: string, key: string, kind: RecoverySelection) {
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

export const fourthEffectsFixture = () => realServerFixture(4)
export const fifthEffectsFixture = () => realServerFixture(5)

export type FourthEffects = Awaited<ReturnType<typeof realServerFixture>>
