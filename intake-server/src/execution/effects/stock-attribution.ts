import { and, desc, eq, isNull } from 'drizzle-orm'
import type { inventoryTransport } from '#/inventory/transport.ts'
import type { ApplyDependencies } from '#/execution/apply.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { responseObject, responsePk } from '#/execution/response.ts'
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
import type { SupportedState } from './effects-state.ts'
import { linkResendAuthorised } from './link-resend.ts'
import { classifyScan, keyHash, type ScanSpecification } from './stock-scan.ts'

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
  if (recovery?.kind === 'verify_effect') {
    await readBack(deps, context, transport, step, recovery, current.remotePks[0], barcode)
    return 'continue'
  }
  if (current.certainty === 'confirmed') {
    return 'continue'
  }
  const resend = recovery?.kind === 'resend_link'
  if (resend && !linkResendAuthorised(current, states)) {
    return 'stop'
  }
  const otherUnknown = states.some(
    (state) => state.certainty === 'unknown' && state.operationKey !== step.operationKey,
  )
  if (otherUnknown || (current.certainty === 'unknown' && !resend)) {
    return 'stop'
  }
  if (
    stock.certainty !== 'confirmed' ||
    stock.remotePks.length !== 1 ||
    stock.verification === 'missing_or_changed' ||
    stock.verification === 'unavailable'
  ) {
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
  const hash = itemBarcodeHash(read, pk)
  if (hash === null) {
    return 'continue'
  }
  const own = hash === keyHash(barcode)
  const linkSent = current.createIntentId !== null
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
      'attribution_conflict',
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

function itemBarcodeHash(read: { status: number; bytes: Buffer }, pk: string) {
  try {
    const row = responseObject(read.bytes)
    return read.status === 200 &&
      responsePk(row.pk) === pk &&
      typeof row.barcode_hash === 'string' &&
      /^([0-9a-f]{32})?$/.test(row.barcode_hash)
      ? row.barcode_hash
      : null
  } catch {
    return null
  }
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
    return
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
    return
  }
  const createIntentId = await latestLink(context, step)
  if (!createIntentId) {
    return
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
      .orderBy(desc(supportedIntents.createdAt), desc(supportedIntents.id))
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
