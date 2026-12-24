import type { SupportedConflictReason } from '#/execution/schema.ts'
import { recordGone, responseObject, responsePk } from '#/execution/response.ts'
import { proveCompleteList, type ListPage } from '#/inventory/complete-list.ts'
import {
  decodeMatchListPage,
  PART_PARAMETER_MODEL,
  type MatchParameter,
} from '#/inventory/match-reads.ts'
import { templateValues, valueRefusal } from '#/inventory/parameter-values.ts'
import { LIST_MAX_PAGE_SIZE } from '#/inventory/transport.ts'
import type { ParameterChange } from './existing-part-changes.ts'

/** What one re-read says of a change: carry on, a conflict, or nothing it can rely on. */
export type ChangeFinding = 'held' | SupportedConflictReason | 'unknown'

/**
 * InvenTree refuses to save a locked Part's parameters (`Part.check_parameter_save` in 1.5.0) while
 * its `PART_ENABLE_LOCKING` setting is on. The app doesn't read it, so a lock always counts.
 */
export function partLockFinding(part: Record<string, unknown>): ChangeFinding {
  if (typeof part.locked !== 'boolean') {
    return 'unknown'
  }
  return part.locked ? 'part_locked' : 'held'
}

/** Whether the template still takes the value; `gone` once InvenTree says it is deleted. */
export function templateFinding(
  written: { template: string; value: string },
  status: number,
  bytes: Buffer,
): ChangeFinding | 'gone' {
  if (recordGone(status, bytes, 'ParameterTemplate')) {
    return 'gone'
  }
  try {
    const row = status === 200 ? responseObject(bytes) : null
    const rules = row && responsePk(row.pk) === written.template ? templateValues(row) : null
    if (!rules) {
      return 'unknown'
    }
    return valueRefusal(rules, written.value) ? 'parameter_value_refused' : 'held'
  } catch {
    return 'unknown'
  }
}

/** Whether the listed parameter still holds the reviewed value. */
export function parameterChangeFinding(change: ParameterChange, bytes: Buffer): ChangeFinding {
  const page = parametersPage(change.part, bytes)
  return page ? parameterFinding(change, page) : 'unknown'
}

/**
 * The rule preparation and the executor share: the value must be the same character for character.
 * Its row shows a change on any page; only a complete list shows the row gone.
 */
export function parameterFinding(
  { part, template, expected }: Pick<ParameterChange, 'part' | 'template' | 'expected'>,
  page: ListPage<MatchParameter>,
): ChangeFinding {
  const complete =
    proveCompleteList([page], { model: PART_PARAMETER_MODEL, id: part }).kind === 'complete'
  const own = page.rows.find((row) => row.pk === expected.row)
  if (own?.template === template && own.data !== expected.data) {
    return 'existing_value_changed'
  }
  if (!complete) {
    return 'unknown'
  }
  return own?.template === template ? 'held' : 'parameter_missing'
}

function parametersPage(part: string, bytes: Buffer) {
  const kind = 'list_part_parameters' as const
  return decodeMatchListPage({ kind, part, limit: LIST_MAX_PAGE_SIZE, offset: 0 }, bytes)
}

/** The changed parameter, from the list its conflict was recorded on. */
export function changedParameter(change: ParameterChange, bytes: Buffer): MatchParameter | null {
  const page = parametersPage(change.part, bytes)
  return page?.rows.find((row) => row.pk === change.expected.row) ?? null
}
