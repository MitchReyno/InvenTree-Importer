import type { Pool } from 'pg'
import { canonical, strictJson } from '@invimport/contracts/json'
import { sha256 } from '#/db/authority.ts'
import { selectSentCreateIntent } from './supported-journal.repository.ts'
import {
  hasOwnManufacturer,
  noteBody,
  parameterModelType,
  partCreateBody,
  supportedCreateBody,
  type SupportedCreateBody,
} from './effects-body.service.ts'
import { partTransferKey } from '#/execution/attachments/part-attachment-plan.ts'
import {
  attributedCreatePks,
  catalogueCreateBody,
  plannedPartSpec,
  resolvedInput,
  sameBody,
} from './catalogue-body.ts'
import { isCatalogueCreateKind } from './catalogue-plan.ts'
import { logicalEffectKey, type EffectsPlan } from './effects-plan.ts'
import { supportedStates, type SupportedState } from './effects-state.service.ts'
import { effectStepKind, type EffectStep } from './effects-step.ts'
import { isRealServerVersion } from './effects-version.ts'
import { isCompanyPartKind } from './existing-part-changes.ts'
import { linkedStockBody, orderCreateBody, receivedStockBody } from './order-bodies.ts'
import { isReceivedLot, orderLotOf } from './order-steps.ts'
import { isOrderStepKind } from './purchase-order-plan.ts'
import { sentDetails } from './stock-line-details.ts'

/**
 * The body of the create a verified record came from, as journalled before it was sent: its digest
 * must hold, and it must carry the approved plan's values for the step plus the record it was made
 * against, so a damaged intent can't confirm a record by comparing nothing.
 */
export async function sentCreateBody(
  pool: Pool,
  runId: string,
  plan: EffectsPlan,
  step: EffectStep,
  current: SupportedState,
): Promise<SupportedCreateBody> {
  if (!current.createIntentId) {
    throw new Error('unattributed_effect_not_verifiable')
  }
  if (current.foundDone && 'kind' in step) {
    // Nothing was sent for it, so the plan says what it must hold.
    const { attributed } = await attributedPks(pool, runId, plan)
    const planned = orderCreateBody(plan, step, attributed)
    if (!planned) {
      throw new Error('verification_binding_unavailable')
    }
    return planned
  }
  const intent = (await selectSentCreateIntent(pool, current, runId)).rows[0]
  if (!intent || !sha256(intent.request_bytes).equals(intent.request_digest)) {
    throw new Error('verification_binding_unavailable')
  }
  let sent: { kind?: unknown; body?: unknown; partPk?: unknown }
  try {
    sent = strictJson(intent.request_bytes.toString('utf8')) as typeof sent
  } catch {
    throw new Error('verification_binding_unavailable')
  }
  const kind = effectStepKind(step)
  if (!sent || sent.kind !== kind || !isBody(sent.body)) {
    throw new Error('verification_binding_unavailable')
  }
  const body: SupportedCreateBody =
    kind === 'part_attachment' && typeof sent.partPk === 'string'
      ? { ...sent.body, model_id: sent.partPk }
      : sent.body
  if (!(await matchesPlan(pool, runId, plan, step, body))) {
    throw new Error('verification_binding_unavailable')
  }
  return body
}

function isBody(value: unknown): value is SupportedCreateBody {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every(
      (item) =>
        item === null ||
        typeof item === 'string' ||
        typeof item === 'boolean' ||
        (Array.isArray(item) && item.every((entry) => typeof entry === 'string')),
    )
  )
}

/**
 * The records a create was made against: the plan's prior record, or the one this run's own create
 * of it was attributed to, whatever that record's state now.
 */
async function attributedPks(pool: Pool, runId: string, plan: EffectsPlan) {
  const created = attributedCreatePks(await supportedStates(pool, runId, plan))

  const attributed = (operationKey: string | null | undefined) =>
    operationKey ? created(operationKey) : null

  const part = (subjectId: string) =>
    plan.parts.find((binding) => binding.subjectId === subjectId)?.prior?.pk ??
    attributed(logicalEffectKey(subjectId, 'create_part'))

  return { attributed, part }
}

async function matchesPlan(
  pool: Pool,
  runId: string,
  plan: EffectsPlan,
  step: EffectStep,
  body: SupportedCreateBody,
) {
  const has = (expected: Record<string, unknown>) =>
    Object.entries(expected).every(
      ([key, value]) => key in body && canonical(body[key]) === canonical(value),
    )

  const { attributed, part } = await attributedPks(pool, runId, plan)
  if (!('kind' in step)) {
    const location = step.locationOperationKey
      ? attributed(step.locationOperationKey)
      : step.location
    const real = isRealServerVersion(plan.version)
    const sent = real
      ? { quantity: step.quantity, ...sentDetails(step.details) }
      : { quantity: step.quantity, barcode: step.barcode }
    const partPk = step.part ?? attributed(step.partOperationKey)
    if (orderLotOf(plan, step.operationKey)) {
      if (partPk === null || location === undefined) {
        return false
      }
      const base = {
        part: partPk,
        quantity: step.quantity,
        location,
        ...sentDetails(step.details),
      }
      const make = isReceivedLot(plan, step.operationKey) ? receivedStockBody : linkedStockBody
      return sameBody(body, make(plan, step, base, attributed))
    }
    // Exactly these fields: an extra one would be compared with the record as if approved.
    return (
      has(sent) &&
      (!real || Object.keys(body).length === Object.keys(sent).length + 2) &&
      body.part !== null &&
      body.part === partPk &&
      'location' in body &&
      body.location === location
    )
  }
  if (isCatalogueCreateKind(step.kind)) {
    return sameBody(body, catalogueCreateBody(plan, step.partSubjectId, attributed))
  }
  if (step.kind === 'create_part') {
    const binding = plan.parts.find((item) => item.subjectId === step.partSubjectId)!
    return sameBody(body, partCreateBody(plannedPartSpec(plan, binding, attributed)))
  }
  if (isOrderStepKind(step.kind)) {
    return sameBody(body, orderCreateBody(plan, step, attributed))
  }
  if (step.kind === 'stock_note') {
    const item = attributed(step.partSubjectId)
    return item !== null && sameBody(body, noteBody(plan, step, item))
  }
  // A new location's or supplier's body depends on the plan alone.
  if (step.kind === 'create_location' || step.kind === 'create_company') {
    return sameBody(body, await supportedCreateBody(pool, runId, plan, step))
  }
  // A Part attachment's create is a file upload: its journal names the Part beside an empty body.
  if (step.kind === 'part_attachment') {
    const transfer = plan.partAttachments.find(
      (item) => partTransferKey(item) === step.operationKey,
    )
    const destination = transfer?.part ?? part(step.partSubjectId)
    return Object.keys(body).length === 1 && destination !== null && body.model_id === destination
  }
  if (isCompanyPartKind(step.kind)) {
    return sameBody(body, resolvedInput(step.input, attributed))
  }
  const destination = part(step.partSubjectId)
  const input = resolvedInput(step.input, attributed)
  if (!input || !has(input) || destination === null) {
    return false
  }
  if (step.kind === 'parameter') {
    return body.model_type === parameterModelType(plan) && body.model_id === destination
  }
  if (step.kind === 'supplier' && hasOwnManufacturer(step)) {
    const manufacturer = attributed(logicalEffectKey(step.partSubjectId, 'manufacturer'))
    return (
      body.part === destination && manufacturer !== null && body.manufacturer_part === manufacturer
    )
  }
  return body.part === destination
}
