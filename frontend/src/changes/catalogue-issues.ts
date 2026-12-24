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

/**
 * Where an issue about a catalogue draft is settled, in Review › Records: on the draft, while the
 * batch still has it, and on the lot's Part when a value there doesn't fit the draft.
 */
export function draftIssueLinks(
  batch: CaptureSnapshotDto,
  { code, catalogue, lot_id: lotId }: ManualIssueDto,
): IssueLink[] {
  const draft = catalogue && draftHref(batch, catalogue.draft_id)
  const partId =
    code === 'catalogue_value_refused'
      ? batch.lots.find((lot) => lot.id === lotId)?.part_subject_id
      : null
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
  ]
}
