import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonical } from '@invimport/contracts/json'
import { isolatedDatabase, seedAuthority } from './database.ts'
import { inventoryFake } from '../fixtures/inventory-fake.ts'
import { transaction } from '#/db/database.ts'
import { FAKE_WRITER_TOKEN } from '#/dev/fake-tokens.ts'
import { selectSupportedRecovery } from '#/execution/effects/effects-recovery.service.ts'
import {
  reserveApprovedStock,
  retainOriginalSource,
  type Reservation,
} from '#/execution/authority.service.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { encodeEffectsPlan, type EffectsStockOperation } from '#/execution/effects/effects-plan.ts'
import {
  buildRealServerPlan,
  type StageEffectsPlanInput,
} from '#/execution/effects/stage-effects-plan.ts'
import { ExternalGate, WriterConnection, durableExclusive } from '#/execution/ownership.service.ts'
import type { TargetProfile } from '#/inventory/transport.ts'
import { executeRun, type ApplyDependencies } from '#/execution/apply.service.ts'

const ORIGINAL = '10000000-0000-4000-8000-000000000011'
const CONTRIBUTION = '20000000-0000-4000-8000-000000000022'

/** One line of an existing Part's stock, approved and applied against an owned InvenTree fake. */
export async function executorFixture() {
  const db = await isolatedDatabase()
  const root = await mkdtemp(join(tmpdir(), 'bench-executor-'))
  let fake: Awaited<ReturnType<typeof inventoryFake>> | undefined
  try {
    fake = await inventoryFake(db.pool, 0, true, true, true, 'inventree-1.5.0-fifth')
    const authority = await seedAuthority(db.pool)
    const planned = (
      operations: EffectsStockOperation[],
      source: Partial<Pick<StageEffectsPlanInput, 'sourceId' | 'originalSourceKey'>> = {},
    ) => buildRealServerPlan({ ...scope, ...source, operations }, 'owned-fake-effects/5')
    const scope = {
      deploymentId: randomUUID(),
      targetId: authority.target,
      contextId: authority.context,
      epoch: randomUUID(),
      continuity: 'owned-fake-instance-17',
      sourceId: randomUUID(),
      originalSourceKey: ORIGINAL,
      mediaConfigured: false,
      mediaInputsDigest: 'e'.repeat(64),
      parts: [],
      partAttachments: [],
      locations: [],
      companies: [],
      evidence: [],
      attachments: [],
      partImages: [],
      gapsFills: [],
    }
    /** A line of the source's stock; each has its own contribution. */
    const line = (
      contributionKey: string = randomUUID(),
      fields: Partial<EffectsStockOperation> = {},
    ): EffectsStockOperation => ({
      operationKey: randomUUID(),
      contributionKey,
      part: '29',
      partOperationKey: null,
      location: '43',
      locationOperationKey: null,
      quantity: '1.00001',
      barcode: contributionBarcode(ORIGINAL, contributionKey),
      details: {},
      tags: [],
      ...fields,
    })
    const { plan } = planned([line(CONTRIBUTION)])
    await db.pool.query('INSERT INTO executor_deployment VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [
      plan.deploymentId,
      plan.epoch,
      plan.targetId,
      plan.contextId,
      fake.origin,
      plan.continuity,
      plan.build,
      plan.capability,
    ])
    await transaction(db.pool, (client) => retainOriginalSource(client, plan))
    await mkdir(join(root, 'witnesses'), { mode: 0o700 })
    await durableExclusive(
      join(root, 'activation.json'),
      canonical({
        enabled: true,
        deploymentId: plan.deploymentId,
        epoch: plan.epoch,
        targetId: plan.targetId,
        contextId: plan.contextId,
        origin: fake.origin,
        continuity: plan.continuity,
        build: plan.build,
        capability: plan.capability,
      }),
    )
    const profile: TargetProfile = {
      kind: 'owned-disposable',
      targetId: plan.targetId,
      contextId: plan.contextId,
      origin: fake.origin,
      protectedOrigins: ['https://protected.invalid'],
      credential: FAKE_WRITER_TOKEN,
      effectsCapability: plan.capability,
    }
    const gate = new ExternalGate(root)
    function reservation(selected = plan): Reservation {
      return {
        approvalId: randomUUID(),
        preparationId: randomUUID(),
        runId: randomUUID(),
        commandId: randomUUID(),
        actorId: authority.actor,
        ...encodeEffectsPlan(selected),
      }
    }
    async function reserve(input = reservation()) {
      return {
        input,
        ...(await transaction(db.pool, (client) => reserveApprovedStock(client, input))),
      }
    }
    async function apply(
      runId: string,
      checkpoint?: ApplyDependencies['checkpoint'],
      recoveryIds: string[] = [],
      stopped = () => false,
    ) {
      const claim = await gate.claim(),
        writer = new WriterConnection(db.url)
      try {
        await writer.acquire(plan.deploymentId)
        return await executeRun(
          { pool: db.pool, writer, gate, claimToken: claim.token, profile, stopped, checkpoint },
          runId,
          recoveryIds,
        )
      } finally {
        await writer.close()
        await claim.releaseAfterReap()
      }
    }
    return {
      db,
      root,
      get fake() {
        return fake!
      },
      authority,
      plan,
      planned,
      line,
      /** The stock creates InvenTree was sent; its scans and links are posts too. */
      creates: async () =>
        (await fake!.records()).filter(
          ({ method, path }) => method === 'POST' && path === '/api/stock/',
        ),
      recover: (runId: string, key = plan.operations[0]!.operationKey) =>
        transaction(db.pool, (client) =>
          selectSupportedRecovery(client, runId, key, authority.actor, 'resume_effect'),
        ),
      profile,
      gate,
      reservation,
      reserve,
      apply,
      async restartFake() {
        const port = fake!.port
        await fake!.close()
        fake = await inventoryFake(db.pool, port, true, true, true, 'inventree-1.5.0-fifth')
      },
      async dispose() {
        await fake!.close()
        await db.dispose()
        await rm(root, { recursive: true, force: true })
      },
    }
  } catch (error) {
    await fake?.close()
    await db.dispose()
    await rm(root, { recursive: true, force: true })
    throw error
  }
}
