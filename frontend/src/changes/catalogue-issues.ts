import {
  specReferenceLabel,
  type CaptureSnapshotDto,
  type ManualIssueDto,
} from '@invimport/contracts'
import { batchHref } from '#/navigation/batch-route'
import { draftHref } from '#/records/catalogue-drafts'

/** An issue's message. The server's can't name a template link, so its two records are added. */
export function issueText(batch: CaptureSnapshotDto, { message, catalogue }: ManualIssueDto) {
  if (catalogue?.kind !== 'category_parameter') {
    return message
  }
  const label = specReferenceLabel(batch, { draft_id: catalogue.draft_id, kind: catalogue.kind })
  return label ? `${message} The link is ${label.replace(/ \(new link\)$/, '')}.` : message
}

export type IssueLink = { label: string; href: string }

/** Issues with what a lot's Part holds, or is to hold, whose choices are on its record. */
const PART_ISSUES: ReadonlySet<string> = new Set([
  'catalogue_value_refused',
  'existing_value_changed',
  'existing_value_gone',
  'invalid_parameter_fill',
  'parameter_fill_no_longer_missing',
  'made_change_undone',
  'part_locked',
  'part_parameter_repeated',
  'part_text_unsupported',
  'parameter_template_deleted',
  'parameter_value_refused',
  'parameter_choice_required',
  'company_part_present',
  'company_part_choice_required',
  'part_not_purchaseable',
  'absence_unproved',
  'existing_part_change_unavailable',
])

/** Issues with what a lot was bought as, which its stock item says. */
const LOT_ISSUES: ReadonlySet<string> = new Set([
  'order_supplier_part_unclear',
  'order_sku_required',
])

/** Codes a draft's issue has too; with a lot and no draft, they are about its Part, or a supplier it names. */
const SHARED_ISSUES: ReadonlySet<string> = new Set([
  'catalogue_record_exists',
  'inventory_read_unavailable',
  'target_choice_changed',
  'prior_record_spec_changed',
  'prior_record_unconfirmed',
  'claim_name_changed',
])

/**
 * Where an issue about a catalogue draft or a lot's Part is settled, in Review › Records: on the
 * draft, while the batch still has it, and on the Part when a value or choice there is at fault.
 */
export function draftIssueLinks(
  batch: CaptureSnapshotDto,
  { code, catalogue, lot_id: lotId }: ManualIssueDto,
): IssueLink[] {
  const draft = catalogue && draftHref(batch, catalogue.draft_id)
  const partId =
    PART_ISSUES.has(code) || (SHARED_ISSUES.has(code) && !catalogue)
      ? batch.lots.find((lot) => lot.id === lotId)?.part_subject_id
      : null
  const stockItemOf = LOT_ISSUES.has(code) ? lotId : null
  return [
    ...(draft ? [{ label: 'Open draft', href: draft }] : []),
    ...(partId
      ? [
          {
            label: 'Open Part',
            href: batchHref(batch.id, {
              tab: 'review',
              view: 'records',
              recordType: 'part',
              recordId: partId,
            }),
          },
        ]
      : []),
    ...(stockItemOf
      ? [
          {
            label: 'Open stock item',
            href: batchHref(batch.id, {
              tab: 'review',
              view: 'records',
              recordType: 'stock_item',
              recordId: stockItemOf,
            }),
          },
        ]
      : []),
  ]
}
