import styled from 'styled-components'
import { webPageUrlAccepted, type SessionHistoryLinkDto } from '@invimport/contracts'
import { Link } from '#/components/ui'
import { batchHref, sessionPageHref, type ProcessingStep } from '#/navigation/batch-route'
import { color } from '#/theme/generated/tokens'

/** Where a history list sits: its batch, the session's job and the step that shows it. */
export type HistoryContext = {
  batchId: string
  jobId: string
  step: ProcessingStep
  /** The one session the view shows, which its links to the session page name. */
  attemptId?: string
  /** The list shows each day once, so its rows show only the time of day. */
  daysShown?: true
  /** Shows and focuses another loaded entry, such as the proposal citing a web read. */
  showEntry?: (entryId: string) => void
  /** The loaded entry that published an output, if it is loaded. */
  outputEntry?: (proposalId: string) => string | undefined
}

/** A link's text and address in this app, or plain text where it no longer leads anywhere. */
export function linkTarget(link: SessionHistoryLinkDto, context: HistoryContext) {
  const { batchId } = context
  switch (link.kind) {
    case 'lot':
      return {
        text: `Open ${link.label} in Review`,
        href: batchHref(batchId, { tab: 'review', view: 'lots', lotId: link.lot_id }),
      }
    case 'map':
      return { text: 'Show on the map', href: batchHref(batchId, { tab: 'review', view: 'map' }) }
    case 'capture_evidence':
      // TODO(#1999): the link's page is dropped, so a later page opens the document at its first.
      return {
        text: `Open ${link.label} in Capture`,
        href: batchHref(batchId, {
          tab: 'capture',
          photoId: link.evidence_id,
          versionId: link.version_id,
        }),
      }
    case 'record':
      return {
        text: `Open ${link.label} in Records`,
        href: batchHref(batchId, {
          tab: 'review',
          view: 'records',
          recordType: 'part',
          recordId: link.part_subject_id,
        }),
      }
    case 'note':
      return { text: `Open the note: ${link.label}`, href: noteHref(link, batchId) }
    case 'question':
      return {
        text: `Question: ${link.label}`,
        href: batchHref(batchId, {
          tab: 'processing',
          step: context.step,
          questionId: link.question_id,
        }),
      }
    case 'failure':
      return {
        text: 'Failure details',
        href: sessionPageHref(batchId, context.step, context.jobId, context.attemptId ?? null),
      }
    case 'external_url':
      return { text: link.label, href: link.url }
    case 'gone':
      return { text: link.label }
  }
}

/** A capture note opens its lot in Review, an evidence note its photo in Capture. */
function noteHref(link: Extract<SessionHistoryLinkDto, { kind: 'note' }>, batchId: string) {
  if (link.evidence_id) {
    return batchHref(batchId, { tab: 'capture', photoId: link.evidence_id })
  }
  if (link.subject_id) {
    return batchHref(batchId, { tab: 'review', view: 'lots', lotId: link.subject_id })
  }
  return batchHref(batchId, { tab: 'capture' })
}

/** One typed link: a web page opens in a new tab marked agent-reported; a gone one is text. */
export function HistoryLink({
  link,
  context,
  labelOnly = false,
}: {
  link: SessionHistoryLinkDto
  context: HistoryContext
  /** Names the target alone, in a list whose heading says what its links are. */
  labelOnly?: boolean
}) {
  const named = linkTarget(link, context)
  const target = labelOnly && 'label' in link ? { ...named, text: link.label } : named
  if (target.href === undefined) {
    return <Gone>{target.text}</Gone>
  }
  if (link.kind === 'external_url') {
    if (!webPageUrlAccepted(link.url)) {
      return <span>{target.text}</span>
    }
    return (
      <span>
        <Link href={target.href} target="_blank" rel="noopener noreferrer">
          {target.text} ↗
        </Link>{' '}
        <Reported>agent-reported</Reported>
      </span>
    )
  }
  return <Link href={target.href}>{target.text}</Link>
}

const Gone = styled.span`
  color: ${color.muted};
`

const Reported = styled.span`
  color: ${color.warn};
`
