import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { SessionHistoryLinkDto } from '@invimport/contracts'
import { batchHref, sessionPageHref } from '#/navigation/batch-route'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { HistoryLink } from './HistoryLink'

const context = { batchId: H.batch, jobId: H.job, step: 'research' as const }

const capture = (photoId?: string) =>
  batchHref(H.batch, photoId ? { tab: 'capture', photoId } : { tab: 'capture' })

const lot = batchHref(H.batch, { tab: 'review', view: 'lots', lotId: H.lot })

const show = (link: SessionHistoryLinkDto, more: { attemptId?: string } = {}) =>
  render(<HistoryLink link={link} context={{ ...context, ...more }} />).container

test.each<[SessionHistoryLinkDto, string, string]>([
  [{ kind: 'lot', lot_id: H.lot, label: 'Packet A' }, 'Open Packet A in Review', lot],
  [
    { kind: 'map', observation_id: H.observation },
    'Show on the map',
    batchHref(H.batch, { tab: 'review', view: 'map' }),
  ],
  [
    {
      kind: 'capture_evidence',
      evidence_id: H.evidence,
      version_id: H.version,
      page: 1,
      label: 'Bag',
    },
    'Open Bag in Capture',
    capture(`${H.evidence}/${H.version}`),
  ],
  [
    { kind: 'record', part_subject_id: H.part, label: 'LM358N' },
    'Open LM358N in Records',
    batchHref(H.batch, {
      tab: 'review',
      view: 'records',
      recordType: 'part',
      recordId: H.part,
    }),
  ],
  [
    { kind: 'question', question_id: H.question, label: 'Which variant?' },
    'Question: Which variant?',
    batchHref(H.batch, { tab: 'processing', step: 'research', questionId: H.question }),
  ],
])('%o opens where it lives', (link, text, href) => {
  show(link)
  expect(screen.getByRole('link', { name: text })).toHaveAttribute('href', href)
})

test.each([
  ['its photo', { evidence_id: H.evidence, subject_id: null }, capture(H.evidence)],
  ['its lot', { subject_id: H.lot }, lot],
  ['Capture, for the whole batch', { subject_id: null }, capture()],
])('a note opens %s', (_where, owner, href) => {
  show({ kind: 'note', note_id: H.note, label: 'Two reels', ...owner })
  expect(screen.getByRole('link', { name: 'Open the note: Two reels' })).toHaveAttribute(
    'href',
    href,
  )
})

test('a failure opens the session shown, or the newest when none is named', () => {
  const failure: SessionHistoryLinkDto = {
    kind: 'failure',
    attempt_id: H.attempt2,
    failure_id: H.failure,
  }

  const page = (attempt: string | null) => sessionPageHref(H.batch, 'research', H.job, attempt)

  show(failure, { attemptId: H.attempt })
  show(failure)
  expect(
    screen.getAllByRole('link', { name: 'Failure details' }).map((a) => a.getAttribute('href')),
  ).toEqual([page(H.attempt), page(null)])
})

test('a web page opens apart from the app and is marked as the agent’s claim', () => {
  show({ kind: 'external_url', url: 'https://example.com/a', label: 'example.com' })
  const link = screen.getByRole('link', { name: 'example.com ↗' })
  expect(link.parentElement).toHaveTextContent('example.com ↗ agent-reported')
  expect(link).toHaveAttribute('href', 'https://example.com/a')
  expect(link).toHaveAttribute('target', '_blank')
  expect(link).toHaveAttribute('rel', 'noopener noreferrer')
})

test.each<SessionHistoryLinkDto>([
  { kind: 'external_url', url: 'javascript:alert(1)', label: 'Datasheet' },
  { kind: 'gone', target: 'lot', label: 'Datasheet' },
])('%o is only text', (link) => {
  expect(show(link)).toHaveTextContent(/^Datasheet$/)
  expect(screen.queryByRole('link')).toBeNull()
})
