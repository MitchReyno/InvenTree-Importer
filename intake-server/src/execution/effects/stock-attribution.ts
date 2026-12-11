import { and, desc, eq, isNull } from 'drizzle-orm'
import type { inventoryTransport } from '#/inventory/transport.ts'
import type { ApplyDependencies } from '#/execution/apply.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { supportedEffects, supportedIntents, supportedResults } from '#/execution/schema.ts'
import {
  checkpointSupportedRequest,
  recordSupportedAssessment,
  recordSupportedConflict,
  type SupportedJournalContext,
  type SupportedRecovery,
} from './effects-journal.ts'
import type { EffectOperation, EffectsStockOperation } from './effects-plan.ts'
import { performSupportedRequest } from './effects-request.ts'
import { dependencyMet, supportedStates, type SupportedState } from './effects-state.ts'
import { recordGone } from '#/execution/response.ts'
import { linkRecovery } from './link-recovery.ts'
import { classifyScan, itemBarcodeHash, keyHash, type ScanSpecification } from './stock-scan.ts'

type Transport = ReturnType<typeof inventoryTransport>

/**
 * Step 1 of a `/4` stock line (design D4): scan the run's own key just before the create. Only a
 * proven miss lets the create be sent; an owner stops the line as `attribution_key_taken`, and an
 * unreadable answer leaves it waiting for an explicit recovery.
 */
export async function scanBeforeCreate(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: EffectsStockOperation,
  recovery: SupportedRecovery | undefined,
): Promise<'create' | 'skip' | 'stop'> {
  const spec: ScanSpecification = {
    kind: 'scan_key',
    step: 'before_create',
    barcode: step.barcode,
  }
  const scan = await performSupportedRequest(
    deps,
    context,
    step,
    'read',
    spec,
    () => transport.scanOwnKey(context.plan, { barcode: step.barcode }),
    recovery,
  )
  if (!scan) {
    return 'stop'
  }
  const outcome = classifyScan(scan.status, scan.bytes, step.barcode)
  if (outcome.kind === 'owner') {
    await recordSupportedConflict(
      context.pool,
      context.runId,
      step.operationKey,
      scan.intentId,
      'attribution_key_taken',
    )
    return 'skip'
  }
  return outcome.kind === 'unowned' ? 'create' : 'skip'
}

/**
 * Steps 3 and 4: read the created item, link the key only when the item has no barcode, then scan
 * again. The link is confirmed only by a read-back naming the item, never by its reply.
 */
export async function applyStockLink(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: EffectOperation,
  recovery: SupportedRecovery | undefined,
  current: SupportedState,
  states: SupportedState[],
): Promise<'continue' | 'stop'> {
  const stock = states.find((state) => state.operationKey === step.dependencies[0])!
  const barcode = step.input.barcode
  if (current.conflict) {
    return 'continue'
  }
  if (recovery?.kind === 'settle_without_link') {
    return settleWithoutLink(deps, context, transport, step, recovery, current, states)
  }
  if (recovery?.kind === 'verify_effect') {
    await readBack(deps, context, transport, step, recovery, current.remotePks[0], barcode)
    return 'continue'
  }
  if (current.certainty === 'confirmed') {
    return 'continue'
  }
  const resend = recovery?.kind === 'resend_link'
  if (resend && linkRecovery(current, states) !== 'resend_link') {
    return 'stop'
  }
  const otherUnknown = states.some(
    (state) => state.certainty === 'unknown' && state.operationKey !== step.operationKey,
  )
  if (otherUnknown || (current.certainty === 'unknown' && !resend)) {
    return 'stop'
  }
  // The rule `linkRecovery` and Review's `dependencyUnconfirmed` use, for every send of a link.
  if (!dependencyMet(step.kind, stock)) {
    return 'continue'
  }
  const pk = stock.remotePks[0]
  // InvenTree replaces an item's barcode on link, so only an unkeyed item is linked.
  const read = await performSupportedRequest(
    deps,
    context,
    step,
    'read',
    { kind: 'get_stock', step: 'before_link', pk },
    () => transport.readSupported(context.plan, 'create_stock', pk),
    recovery,
  )
  if (!read) {
    return 'stop'
  }
  const linkSent = current.createIntentId !== null
  // A deleted item can never be linked, so a link never sent settles rather than resuming forever.
  if (!linkSent && recordGone(read.status, read.bytes, 'StockItem')) {
    await recordSupportedConflict(
      context.pool,
      context.runId,
      step.operationKey,
      read.intentId,
      'link_item_missing',
    )
    return 'continue'
  }
  const hash = itemBarcodeHash(read.status, read.bytes, pk)
  if (hash === null) {
    return 'continue'
  }
  const own = hash === keyHash(barcode)
  const foreign = hash !== '' && !own
  // An earlier link of this run may still commit and replace that barcode, so the link stays
  // unknown for a read-back rather than settling as a conflict.
  if (foreign && linkSent) {
    return 'stop'
  }
  // The run's own key reaches an item only through this link, so without one it is not ours.
  if (foreign || (own && !linkSent)) {
    await recordSupportedConflict(
      context.pool,
      context.runId,
      step.operationKey,
      read.intentId,
      foreign ? 'attribution_conflict' : 'attribution_key_unlinked',
    )
    return 'continue'
  }
  if (hash === '') {
    await performSupportedRequest(
      deps,
      context,
      step,
      'create',
      { kind: 'link_stock_barcode', linkedPk: pk, body: { barcode, stockitem: pk } },
      () => transport.sendStockLink(context.plan, barcode, pk),
      recovery,
    )
  }
  await readBack(deps, context, transport, step, recovery, pk, barcode)
  return 'continue'
}

/**
 * The operator's settle of a link that can make no other progress. It scans the key once more, so
 * a link that landed is confirmed and a key on another item is a conflict, and records
 * `link_not_attributed` against that scan only if the journal, read again, still offers the
 * settle. A link landing after the scan is the recorded risk (design "Risks and open decisions").
 */
async function settleWithoutLink(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: EffectOperation,
  recovery: SupportedRecovery,
  current: SupportedState,
  states: SupportedState[],
): Promise<'continue' | 'stop'> {
  if (linkRecovery(current, states) !== 'settle_without_link') {
    return 'stop'
  }
  const scanId = await readBack(
    deps,
    context,
    transport,
    step,
    recovery,
    current.remotePks[0],
    step.input.barcode,
  )
  const fresh = await supportedStates(context.pool, context.runId, context.plan)
  const after = fresh.find((state) => state.operationKey === step.operationKey)
  if (after?.conflict || after?.certainty === 'confirmed') {
    return 'continue'
  }
  // Settle only on this scan's own finding of no owner; anything else leaves the link's offers.
  const settles =
    after !== undefined &&
    scanId !== null &&
    after.linkFacts?.receipt?.intentId === scanId &&
    linkRecovery(after, fresh) === 'settle_without_link'
  if (!settles) {
    return 'stop'
  }
  await recordSupportedConflict(
    context.pool,
    context.runId,
    step.operationKey,
    scanId,
    'link_not_attributed',
  )
  return 'continue'
}

async function readBack(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: EffectOperation,
  recovery: SupportedRecovery | undefined,
  pk: string,
  barcode: string,
) {
  if (recovery) {
    await closeInterruptedLinks(context, step, pk)
  }
  const spec: ScanSpecification & { pk: string } = {
    kind: 'scan_key',
    step: 'read_back',
    barcode,
    pk,
  }
  const scan = await performSupportedRequest(
    deps,
    context,
    step,
    'verify',
    spec,
    () => transport.scanOwnKey(context.plan, { barcode }),
    recovery,
  )
  if (!scan) {
    return null
  }
  const outcome = classifyScan(scan.status, scan.bytes, barcode)
  if (outcome.kind === 'owner' && outcome.pk !== pk) {
    await recordSupportedConflict(
      context.pool,
      context.runId,
      step.operationKey,
      scan.intentId,
      'attribution_conflict',
    )
    return scan.intentId
  }
  const createIntentId = await latestLink(context, step)
  if (!createIntentId) {
    return null
  }
  await recordSupportedAssessment(
    context.pool,
    context.runId,
    step.operationKey,
    scan.intentId,
    createIntentId,
    outcome.kind === 'owner'
      ? 'matches'
      : outcome.kind === 'unowned'
        ? 'missing_or_changed'
        : 'unavailable',
    pk,
  )
  return scan.intentId
}

/** The latest link send with a recorded outcome, which a read-back's receipt names. */
async function latestLink(context: SupportedJournalContext, step: EffectOperation) {
  const rows = await executeDatabaseQuery(
    queryDatabase(context.pool)
      .select({ id: supportedIntents.id })
      .from(supportedIntents)
      .innerJoin(supportedEffects, eq(supportedEffects.intentId, supportedIntents.id))
      .where(
        and(
          eq(supportedIntents.runId, context.runId),
          eq(supportedIntents.operationKey, step.operationKey),
          eq(supportedIntents.kind, 'create'),
        ),
      )
      .orderBy(desc(supportedIntents.sequence))
      .limit(1),
  )
  return rows[0]?.id ?? null
}

/**
 * A link intent left without a result by a crash may have been sent. A link can only key the item
 * it names, so under a later recovery it is recorded as lost and attributed to that item.
 */
async function closeInterruptedLinks(
  context: SupportedJournalContext,
  step: EffectOperation,
  pk: string,
) {
  const open = await executeDatabaseQuery(
    queryDatabase(context.pool)
      .select({ id: supportedIntents.id })
      .from(supportedIntents)
      .leftJoin(supportedResults, eq(supportedResults.intentId, supportedIntents.id))
      .where(
        and(
          eq(supportedIntents.runId, context.runId),
          eq(supportedIntents.operationKey, step.operationKey),
          eq(supportedIntents.kind, 'create'),
          isNull(supportedResults.intentId),
        ),
      ),
  )
  for (const row of open) {
    await checkpointSupportedRequest(context, step, 'create', row.id, 'transport_loss', null, {
      pks: [pk],
      confirmed: false,
    })
  }
}
