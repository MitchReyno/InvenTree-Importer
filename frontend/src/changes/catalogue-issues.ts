import {
  specReferenceLabel,
  type CaptureSnapshotDto,
  type ManualIssueDto,
} from '@invimport/contracts'
import { draftHref } from '#/records/catalogue-drafts'

/** An issue's message. The server's can't name a template link, so its two records are added. */
export function issueText(batch: CaptureSnapshotDto, { message, catalogue }: ManualIssueDto) {
  if (catalogue?.kind !== 'category_parameter') {
    return message
  }
  const label = specReferenceLabel(batch, { draft_id: catalogue.draft_id, kind: catalogue.kind })
  return label ? `${message} The link is ${label.replace(/ \(new link\)$/, '')}.` : message
}

/** The draft an issue is about, in Review › Records, while the batch still has it. */
export function issueDraftHref(batch: CaptureSnapshotDto, { catalogue }: ManualIssueDto) {
  return catalogue && draftHref(batch, catalogue.draft_id)
}
