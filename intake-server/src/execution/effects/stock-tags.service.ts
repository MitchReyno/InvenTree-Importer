import type { inventoryTransport } from '#/inventory/transport.ts'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import {
  closeInterruptedWrites,
  latestSend,
  recordSupportedAssessment,
  recordSupportedConflict,
  type SupportedJournalContext,
  type SupportedRecovery,
} from './effects-journal.service.ts'
import type { EffectOperation } from './effects-plan.ts'
import { performSupportedRequest } from './effects-request.service.ts'
import { settleDeletedCreate, type OwnRecordRead } from './deleted-parent.service.ts'
import { supportedStates, type SupportedState } from './effects-state.service.ts'
import { dependencyMet } from './state-rules.ts'
import { classifyTags, type TagsReadSpecification } from './stock-tags.ts'
import { tagsRecovery } from './tags-recovery.ts'

interface TagsStep {
  deps: ApplyDependencies
  context: SupportedJournalContext
  transport: ReturnType<typeof inventoryTransport>
  step: EffectOperation
  recovery: SupportedRecovery | undefined
  current: SupportedState
}

/**
 * A `/5` stock line's tags, after its link: read the item, set its tags only while it has none,
 * then read them back. InvenTree replaces every tag on an update, so tags the plan doesn't name
 * are never written over, and only the read-back confirms the step.
 */
export async function applyStockTags(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: ReturnType<typeof inventoryTransport>,
  step: EffectOperation,
  recovery: SupportedRecovery | undefined,
  current: SupportedState,
  states: SupportedState[],
): Promise<'continue' | 'stop'> {
  if (current.conflict) {
    return 'continue'
  }
  const work: TagsStep = { deps, context, transport, step, recovery, current }
  if (recovery?.kind === 'verify_effect') {
    await readBack(work, current.remotePks[0])
    return 'continue'
  }
  if (current.certainty === 'confirmed') {
    return 'continue'
  }
  const resend = recovery?.kind === 'resend_tags'
  if (resend && tagsRecovery(current, states) !== 'resend_tags') {
    return 'stop'
  }
  const otherUnknown = states.some(
    (state) => state.certainty === 'unknown' && state.operationKey !== step.operationKey,
  )
  if (otherUnknown || (current.certainty === 'unknown' && !resend)) {
    return 'stop'
  }
  const needs = step.dependencies.map((key) => states.find((state) => state.operationKey === key))
  if (!needs.every((state) => dependencyMet(step.kind, state))) {
    return 'continue'
  }
  return setTags(work, needs[0]!.remotePks[0])
}

/** The line's approved tags; the step itself names them only by digest. */
function plannedTags({ context, step }: TagsStep) {
  const line = context.plan.operations.find((item) => item.operationKey === step.partSubjectId)
  if (!line?.tags?.length) {
    throw new Error('stock_tags_missing')
  }
  return line.tags
}

async function setTags(work: TagsStep, pk: string): Promise<'continue' | 'stop'> {
  const { deps, context, transport, step, recovery, current } = work
  const tags = plannedTags(work)
  const sentBefore = current.createIntentId !== null
  const read = await readTags(work, 'read', 'before_tags', pk)
  if (!read) {
    return 'stop'
  }
  if (read.found === 'unreadable') {
    return 'continue'
  }
  if (read.found === 'gone') {
    await settleGone(work, read)
    return 'continue'
  }
  // Before any update of this run, even the planned tags are someone else's.
  if (read.found === 'other' || (read.found === 'planned' && !sentBefore)) {
    await settleOtherTags(work, read.intentId)
    return 'continue'
  }
  if (read.found === 'none') {
    // TODO(#1343): tags added since that read are replaced unnoticed, as InvenTree has no conditional update.
    await performSupportedRequest(
      deps,
      context,
      step,
      'create',
      { kind: 'stock_tags', updatedPk: pk, body: { tags } },
      () => transport.sendStockTags(context.plan, pk, tags),
      recovery,
    )
    // A refused update left the item as it was, so whatever it holds now is someone else's.
    if ((await freshState(work)).rejected) {
      return 'continue'
    }
  }
  await readBack(work, pk)
  return 'continue'
}

async function readTags(
  work: TagsStep,
  kind: 'read' | 'verify',
  step: TagsReadSpecification['step'],
  pk: string,
) {
  const spec: TagsReadSpecification = { kind: 'get_tagged_stock', step, pk }
  const read = await performSupportedRequest(
    work.deps,
    work.context,
    work.step,
    kind,
    spec,
    () => work.transport.readTaggedStock(work.context.plan, pk),
    work.recovery,
  )
  return read
    ? { ...read, found: classifyTags(read.status, read.bytes, pk, plannedTags(work)) }
    : null
}

function settleOtherTags({ context, step }: TagsStep, intentId: string) {
  const { pool, runId } = context
  return recordSupportedConflict(pool, runId, step.operationKey, intentId, 'tags_conflict')
}

/**
 * The item's deletion settles only an update left unknown. One never sent needs no conflict: its
 * item now reads as deleted (`targetDeleted`). The step's state is read again, since this attempt
 * may have sent its first update.
 */
async function settleGone(work: TagsStep, read: OwnRecordRead) {
  await settleDeletedCreate(work.deps, work.context, await freshState(work), read)
}

async function freshState({ context, step }: TagsStep) {
  const states = await supportedStates(context.pool, context.runId, context.plan)
  return states.find((item) => item.operationKey === step.operationKey)!
}

async function readBack(work: TagsStep, pk: string) {
  const { context, step, recovery, current } = work
  if (recovery) {
    await closeInterruptedWrites(context, step, pk)
  }
  const read = await readTags(work, 'verify', 'read_back', pk)
  if (!read) {
    return
  }
  // Tags once confirmed stay confirmed; a later change is only reported.
  if (current.certainty !== 'confirmed' && read.found === 'other') {
    return settleOtherTags(work, read.intentId)
  }
  const createIntentId = await latestSend(context, step)
  if (!createIntentId) {
    return
  }
  await recordSupportedAssessment(
    context.pool,
    context.runId,
    step.operationKey,
    read.intentId,
    createIntentId,
    read.found === 'planned'
      ? 'matches'
      : read.found === 'unreadable'
        ? 'unavailable'
        : 'missing_or_changed',
    pk,
  )
  if (read.found === 'gone') {
    await settleGone(work, read)
  }
}
