import type { Pool, PoolClient } from 'pg'
import { canonical, DecodeError } from '@invimport/contracts/json'
import { verifyBytes } from '#/db/authority.ts'
import {
  retainPartTransfers,
  requirePartTransfers,
} from '#/execution/attachments/part-attachment-index.service.ts'
import { claimsReader, type ClaimChain, type ClaimsReader } from '#/execution/claims.service.ts'
import { selectPriorPartRunPlan, selectRunPlan } from '#/execution/runs.repository.ts'
import {
  insertPartIdentity,
  insertRecordIdentity,
  insertSupportedOperation,
  selectCreatedPart,
  selectPartIdentity,
  selectPriorRecordIdentity,
  selectRecordIdentity,
  selectSupportedOperations,
} from './identities.repository.ts'
import { catalogueCreateKey } from './catalogue-plan.ts'
import { supportedStates } from './effects-state.service.ts'
import {
  companyCreateKey,
  decodeEffectsPlan,
  locationCreateKey,
  logicalEffectKey,
  type EffectsPlan,
  type RecordPrior,
} from './effects-plan.ts'
import { orderStepKey, type PurchaseOrderPlan } from './purchase-order-plan.ts'

export function indexedSupportedOperations(plan: EffectsPlan) {
  return [
    ...plan.effects.map((effect) => ({
      key: effect.operationKey,
      subject: effect.partSubjectId,
      kind: effect.kind,
      spec: effect,
    })),
    ...plan.operations.map((operation) => ({
      key: operation.operationKey,
      subject: null,
      kind: 'create_stock',
      spec: operation,
    })),
  ]
}

/**
 * Keeps what a run is approved for, each new claim after the released one it follows. The caller
 * holds the source's guard; a live claim here is one its approval should already have refused.
 */
export async function retainSupportedIndex(
  client: PoolClient,
  runId: string,
  plan: EffectsPlan,
  claims: ClaimsReader = claimsReader(client),
) {
  const follows = (chain: ClaimChain | null) => {
    if (chain?.live) {
      throw new Error('claim_live')
    }
    return chain?.last.runId ?? null
  }

  for (const operation of indexedSupportedOperations(plan)) {
    const bytes = Buffer.from(canonical(operation.spec))
    await insertSupportedOperation(client, runId, operation, bytes)
  }
  await retainPartTransfers(client, runId, plan, claims)
  for (const binding of recordBindings(plan)) {
    if (binding.prior) {
      await requirePriorRecord(client, plan, binding.draftId, binding.specDigest, binding.prior)
      continue
    }
    const replaces = follows(await claims.record(plan, binding.draftId))
    await insertRecordIdentity(client, plan, binding, runId, replaces)
  }
  for (const binding of plan.parts) {
    if (!binding.prior) {
      await insertPartIdentity(
        client,
        plan,
        binding,
        runId,
        logicalEffectKey(binding.subjectId, 'create_part'),
        follows(await claims.part(plan, binding.subjectId)),
      )
    } else {
      await requirePriorPart(client, plan, binding.subjectId, binding.specDigest, binding.prior)
    }
  }
}

export async function requirePriorPart(
  client: Pool | PoolClient,
  plan: EffectsPlan,
  subjectId: string,
  specDigest: string,
  prior: { runId: string; intentId: string; pk: string },
) {
  const createdParts = await selectCreatedPart(client, plan, subjectId, prior)
  const row = createdParts[0]
  if (!row || row.specDigest.toString('hex') !== specDigest) {
    throw new DecodeError('prior_part_binding_invalid')
  }
  const approved = await selectPriorPartRunPlan(client, prior)
  const retained = approved[0]
  if (!retained) {
    throw new DecodeError('prior_part_authority_missing')
  }
  const original = decodeEffectsPlan(retained.plan_bytes, retained.plan_digest)
  const binding = original.parts.find((part) => part.subjectId === subjectId)
  if (
    original.targetId !== plan.targetId ||
    original.originalSourceKey !== plan.originalSourceKey ||
    !binding ||
    binding.prior !== null ||
    binding.specDigest !== specDigest
  ) {
    throw new DecodeError('prior_part_binding_invalid')
  }
  const state = (await supportedStates(client, prior.runId, original)).find(
    (state) => state.operationKey === row.operationKey,
  )
  if (
    state?.certainty !== 'confirmed' ||
    state.remotePks.length !== 1 ||
    state.remotePks[0] !== prior.pk ||
    state.createIntentId !== prior.intentId
  ) {
    throw new DecodeError('prior_part_unconfirmed')
  }
}

export async function requireSupportedIndex(
  client: Pool | PoolClient,
  runId: string,
  plan: EffectsPlan,
) {
  const indexed = await selectSupportedOperations(client, runId)
  const expected = indexedSupportedOperations(plan)
  if (indexed.length !== expected.length) {
    throw new DecodeError('supported_index_missing')
  }
  for (const operation of expected) {
    const stored = indexed.find((row) => row.operationKey === operation.key)
    if (!stored || stored.kind !== operation.kind || stored.partSubjectId !== operation.subject) {
      throw new DecodeError('supported_index_mismatch')
    }
    verifyBytes(stored.specBytes, stored.specDigest)
    if (stored.specBytes.toString('utf8') !== canonical(operation.spec)) {
      throw new DecodeError('supported_index_mismatch')
    }
  }
  await requirePartTransfers(client, runId, plan)
  await requireRecordIdentities(client, runId, plan)
  for (const binding of plan.parts) {
    if (binding.prior) {
      await requirePriorPart(client, plan, binding.subjectId, binding.specDigest, binding.prior)
    } else {
      const identities = await selectPartIdentity(client, plan, binding, runId)
      const row = identities[0]
      if (
        !row ||
        row.operationKey !== logicalEffectKey(binding.subjectId, 'create_part') ||
        row.specDigest.toString('hex') !== binding.specDigest
      ) {
        throw new DecodeError('part_identity_missing')
      }
    }
  }
}

/** A reused record must be the exact confirmed output of the original run's create. */
export async function requirePriorRecord(
  client: Pool | PoolClient,
  plan: EffectsPlan,
  draftId: string,
  specDigest: string,
  prior: RecordPrior,
) {
  const operationKey = await requirePriorRecordIdentity(client, plan, draftId, specDigest, prior)
  // Journal-derived state: an explicit positive inspection confirms an uncertain create.
  const states = await supportedStates(client, prior.runId, await priorPlan(client, prior.runId))
  const state = states.find((item) => item.operationKey === operationKey)
  if (
    state?.certainty !== 'confirmed' ||
    state.createIntentId !== prior.intentId ||
    state.remotePks.length !== 1 ||
    state.remotePks[0] !== prior.pk ||
    state.verification === 'missing_or_changed' ||
    state.verification === 'unavailable'
  ) {
    throw new DecodeError('prior_record_unconfirmed')
  }
}

/**
 * Every location and supplier all of a plan's lines reuse is still its original run's usable
 * confirmed output. One only Parts name, a supplier or a catalogue record, is read in InvenTree
 * before each create that names it instead.
 */
export async function reusedRecordsUsable(client: Pool | PoolClient, plan: EffectsPlan) {
  for (const binding of referenceBindings(plan)) {
    if (!binding.prior || ('onlyForParts' in binding && binding.onlyForParts)) {
      continue
    }
    try {
      await requirePriorRecord(client, plan, binding.draftId, binding.specDigest, binding.prior)
    } catch {
      return false
    }
  }
  return true
}

/** The immutable part of a reuse binding: the original run's identity row and spec digest. */
async function requirePriorRecordIdentity(
  client: Pool | PoolClient,
  plan: EffectsPlan,
  draftId: string,
  specDigest: string,
  prior: RecordPrior,
) {
  const rows = await selectPriorRecordIdentity(client, plan, draftId, prior)
  const row = rows[0]
  if (!row || row.specDigest.toString('hex') !== specDigest) {
    throw new DecodeError('prior_record_binding_invalid')
  }
  return row.operationKey
}

/** The locations and suppliers a plan's stock and companies come from. */
function referenceBindings(plan: EffectsPlan) {
  return [
    ...(plan.locations ?? []).map((binding) => ({
      ...binding,
      kind: 'location' as const,
      key: locationCreateKey(binding.draftId),
    })),
    ...(plan.companies ?? []).map((binding) => ({
      ...binding,
      kind: 'company' as const,
      key: companyCreateKey(binding.draftId),
    })),
  ]
}

const orderBinding = ({ draftId, specDigest, prior }: PurchaseOrderPlan) => ({
  draftId,
  specDigest,
  prior,
  kind: 'purchase_order' as const,
  key: orderStepKey(draftId, 'create_order'),
})

/** Every record an earlier or this run of the source makes from a draft, one identity each. */
function recordBindings(plan: EffectsPlan) {
  return [
    ...referenceBindings(plan),
    ...(plan.catalogue ?? []).map((binding) => ({ ...binding, key: catalogueCreateKey(binding) })),
    ...(plan.purchaseOrder ? [orderBinding(plan.purchaseOrder)] : []),
  ]
}

/** Every record binding keeps its identity row; a reuse still names its original create. */
async function requireRecordIdentities(
  client: Pool | PoolClient,
  runId: string,
  plan: EffectsPlan,
) {
  for (const binding of recordBindings(plan)) {
    if (binding.prior) {
      await requirePriorRecordIdentity(
        client,
        plan,
        binding.draftId,
        binding.specDigest,
        binding.prior,
      )
      continue
    }
    const rows = await selectRecordIdentity(client, plan, binding, runId)
    const row = rows[0]
    if (
      !row ||
      row.kind !== binding.kind ||
      row.operationKey !== binding.key ||
      row.specDigest.toString('hex') !== binding.specDigest
    ) {
      throw new DecodeError('record_identity_missing')
    }
  }
}

async function priorPlan(client: Pool | PoolClient, runId: string) {
  const approved = await selectRunPlan(client, runId)
  if (!approved[0]) {
    throw new DecodeError('prior_record_authority_missing')
  }
  return decodeEffectsPlan(approved[0].bytes, approved[0].digest)
}
