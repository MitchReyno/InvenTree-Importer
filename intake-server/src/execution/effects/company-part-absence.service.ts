import type { ApplyDependencies } from '#/execution/apply.service.ts'
import type { SupportedConflictReason } from '#/execution/schema.ts'
import { proveCompleteList, type ListPage } from '#/inventory/complete-list.ts'
import { decodeMatchListPage } from '#/inventory/match-reads.ts'
import {
  LIST_MAX_PAGE_SIZE,
  type inventoryTransport,
  type MatchListOperation,
} from '#/inventory/transport.ts'
import type { SupportedCreateBody } from './effects-body.service.ts'
import {
  recordSupportedConflict,
  type SupportedJournalContext,
  type SupportedRecovery,
} from './effects-journal.service.ts'
import type { EffectOperation } from './effects-plan.ts'
import { performSupportedRequest } from './effects-request.service.ts'
import { isCompanyPartKind, type CompanyPartKind } from './existing-part-changes.ts'

export type CompanyPartStep = EffectOperation & { kind: CompanyPartKind }

export function isCompanyPartStep(step: { kind?: string }): step is CompanyPartStep {
  return step.kind !== undefined && isCompanyPartKind(step.kind)
}

/** A company part as its list gives it, whichever kind it is. */
export interface CompanyPartRow {
  pk: string
  number: string | null
}

const PAGE = { limit: LIST_MAX_PAGE_SIZE, offset: 0 }
const PRESENT: Readonly<Record<CompanyPartKind, SupportedConflictReason>> = {
  add_manufacturer_part: 'manufacturer_part_present',
  add_supplier_part: 'supplier_part_present',
}

/** The Part's company parts of the company a create names, whatever their numbers. */
function companyPartList(kind: CompanyPartKind, part: string, company: string): MatchListOperation {
  return kind === 'add_manufacturer_part'
    ? { kind: 'list_manufacturer_parts', part, manufacturer: company, ...PAGE }
    : { kind: 'list_supplier_parts', part, supplier: company, ...PAGE }
}

/** That list's rows, or null when the reply is unusable. */
export function companyPartRows(
  kind: CompanyPartKind,
  part: string,
  company: string,
  bytes: Buffer,
): ListPage<CompanyPartRow> | null {
  const operation = companyPartList(kind, part, company)
  if (operation.kind === 'list_manufacturer_parts') {
    const page = decodeMatchListPage(operation, bytes)
    return page && { ...page, rows: page.rows.map((row) => ({ pk: row.pk, number: row.MPN })) }
  }
  if (operation.kind !== 'list_supplier_parts') {
    return null
  }
  const page = decodeMatchListPage(operation, bytes)
  return page && { ...page, rows: page.rows.map((row) => ({ pk: row.pk, number: row.SKU })) }
}

/**
 * The rule preparation and the executor share: a row on any page shows the company has a part, and
 * only a complete empty list shows it has none.
 */
export function absenceFinding(page: ListPage<CompanyPartRow>): 'present' | 'absent' | 'unknown' {
  if (page.rows.length) {
    return 'present'
  }
  return proveCompleteList([page], null).kind === 'complete' ? 'absent' : 'unknown'
}

/**
 * The last read before a company part is created: the Part must have none of that company. One
 * found, on any page, is a conflict; only a complete empty list lets the create be sent.
 */
export async function companyPartAbsent(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Pick<ReturnType<typeof inventoryTransport>, 'matchList'>,
  step: CompanyPartStep,
  body: SupportedCreateBody,
  recovery: SupportedRecovery | undefined,
): Promise<'send' | 'conflict' | 'stop'> {
  const part = body.part as string
  const company = (body.manufacturer ?? body.supplier) as string
  const operation = companyPartList(step.kind, part, company)
  // Journal bytes are canonical text, so the page bounds are retained as decimal strings.
  const specification = { ...operation, limit: String(PAGE.limit), offset: String(PAGE.offset) }
  const listed = await performSupportedRequest(
    deps,
    context,
    step,
    'read',
    specification,
    () => transport.matchList(context.plan, operation),
    recovery,
  )
  const found =
    listed?.status === 200 ? companyPartRows(step.kind, part, company, listed.bytes) : null
  const finding = found ? absenceFinding(found) : 'unknown'
  if (!listed || finding === 'unknown') {
    return 'stop'
  }
  if (finding === 'present') {
    await recordSupportedConflict(
      context.pool,
      context.runId,
      step.operationKey,
      listed.intentId,
      PRESENT[step.kind],
    )
    return 'conflict'
  }
  return 'send'
}
