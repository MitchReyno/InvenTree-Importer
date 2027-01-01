import type { ManualIssueDto } from '@invimport/contracts'
import type { CatalogueRecord } from '#/execution/effects/catalogue-plan.ts'
import type { CompanyBinding } from '#/execution/effects/effects-plan.ts'
import { draftIssue, draftName, insteadOf, shortened } from './catalogue-material.ts'
import { issue } from './model.ts'

const codeOf = (found: boolean) => (found ? 'target_choice_changed' : 'inventory_read_unavailable')

/** What an earlier round made, once it can't be read, or was found and isn't what was made. */
function problem(
  made: string,
  found: boolean,
  { changed, deleted }: { changed: string; deleted: string },
) {
  return found
    ? `${made} ${changed}`
    : `${made} couldn’t be read in InvenTree. Prepare again. If it was deleted there, ${deleted}`
}

export function madeRecordIssue(
  record: CatalogueRecord | CompanyBinding,
  lotId: string,
  found: boolean,
): ManualIssueDto {
  const message = problem(`The record an earlier round made for ${draftName(record)}`, found, {
    changed: `can no longer be used. Look at it in InvenTree, or ${insteadOf(record)}.`,
    deleted: `${insteadOf(record)}.`,
  })
  return 'kind' in record
    ? draftIssue(codeOf(found), message, record, lotId)
    : issue(codeOf(found), message, lotId)
}

export function madePartIssue(name: string, lotId: string, found: boolean): ManualIssueDto {
  const message = problem(`The Part an earlier round made for “${shortened(name)}”`, found, {
    changed:
      'has another name, category or tags in InvenTree now. Put it back there, or choose that Part for this lot in Review.',
    deleted: 'move this lot to a new Part proposal in Review.',
  })
  return issue(codeOf(found), message, lotId)
}
