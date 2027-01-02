import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { BatchAttentionDto } from '@invimport/contracts'
import { batchHref } from '#/navigation/batch-route'
import type { ProcessingSource } from '#/processing/source'
import type { Standing } from '#/queries/standing'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { NeedsYouCard } from './NeedsYouCard'

type Question = ProcessingSource['questions'][number]

function show(
  questions: Partial<Question>[],
  standing: Standing = 'updating',
  sourceStanding: Standing = 'current',
) {
  // The card reads only the source's questions.
  const source = { questions } as unknown as ProcessingSource

  return render(
    <NeedsYouCard
      batchId={H.batch}
      standing={standing}
      source={source}
      sourceStanding={sourceStanding}
    />,
  ).container
}

const question: Partial<Question> = {
  id: H.question,
  step: 'research',
  title: 'Which variant is this?',
  kind: 'Identity',
  subject: 'Packet A',
  assumption: 'ATmega328P-AU',
}

test('before the counts are read, the agents’ own questions are shown and linked', () => {
  const container = show([question])

  expect(container).toHaveTextContent('Which variant is this?')
  expect(container).toHaveTextContent('Packet A · ATmega328P-AU')
  expect(container).not.toHaveTextContent('unavailable')
  const route = { tab: 'processing', step: 'research', questionId: H.question } as const
  const hrefs = screen.getAllByRole('link').map((link) => link.getAttribute('href'))
  expect(hrefs).toContain(batchHref(H.batch, route))
})

test('a failed read says what is missing, and never that nothing is', () => {
  expect(show([question], 'unavailable')).toHaveTextContent('Agent questions are shown.')
  const none = show([], 'unavailable')
  expect(none).toHaveTextContent(/so Review and Changes items are not listed\.$/)
})

test('a question only Processing knows is shown, with how its own read stands', () => {
  // The list reads only the items.
  const attention = { items: [] as unknown[] } as BatchAttentionDto
  const source = { questions: [question] } as unknown as ProcessingSource
  const { container } = render(
    <NeedsYouCard
      batchId={H.batch}
      attention={attention}
      standing="current"
      source={source}
      sourceStanding="updating"
    />,
  )

  expect(container).toHaveTextContent(/^Needs you1Updating…/)
  expect(container).toHaveTextContent('Which variant is this?')
})

test('a read under way says it is updating', () => {
  expect(show([])).toHaveTextContent(/^Needs youUpdating…$/)
})

test('the agents’ own questions say the rest of the list is still to come', () => {
  expect(show([question])).toHaveTextContent(/^Needs youUpdating…/)
  expect(show([question], 'unavailable', 'unavailable')).toHaveTextContent('Status unavailable')
})

type Item = BatchAttentionDto['items'][number]

const reviewItem: Item = {
  key: 'decision:r1',
  group: 'decision',
  tab: 'review',
  title: 'Choose the 1N4148 part',
  detail: null,
  route: `${H.batch}/review/records/part/r1`,
}
const failedJob: Item = {
  key: 'failed:j1',
  group: 'failed_job',
  tab: 'processing',
  title: 'Images failed for Packet C',
  detail: null,
  route: `${H.batch}/processing/images`,
}
const listedQuestion: Item = {
  key: `question:${H.question}`,
  group: 'question',
  tab: 'processing',
  title: 'Which variant is this?',
  detail: null,
  route: `${H.batch}/processing/research/${H.question}`,
}

const STANDINGS: Standing[] = ['current', 'updating', 'unavailable']
const LISTS: [string, Item[]][] = [
  ['nothing', []],
  ['Review only', [reviewItem]],
  ['a failed job', [failedJob]],
  ['the question', [listedQuestion]],
  ['a failed job and Review', [failedJob, reviewItem]],
]
const mixes = LISTS.flatMap(([name, items]) =>
  STANDINGS.flatMap((standing) =>
    STANDINGS.flatMap((sourceStanding) =>
      [false, true].flatMap((truncated) =>
        [false, true].map((asks) => ({ name, items, standing, sourceStanding, truncated, asks })),
      ),
    ),
  ),
)

test.each(mixes)(
  'lists $name, read $standing, Processing $sourceStanding, cut off $truncated, asked $asks: claims only what it can',
  ({ items, standing, sourceStanding, truncated, asks }) => {
    const attention = { items, items_truncated: truncated } as BatchAttentionDto
    const source = { questions: asks ? [question] : [] } as unknown as ProcessingSource
    const { container } = render(
      <NeedsYouCard
        batchId={H.batch}
        attention={attention}
        standing={standing}
        source={source}
        sourceStanding={sourceStanding}
      />,
    )
    const rows = screen.queryAllByRole('listitem').length
    const complete = standing === 'current' && !truncated

    // Only a current and whole list says that nothing waits.
    expect(/Nothing (here )?needs you/.test(container.textContent)).toBe(complete && rows === 0)
    // A question in either read is shown, once, ahead of anything else.
    const shown = screen.queryAllByRole('link', { name: /Which variant/ }).length
    const listed = items.includes(listedQuestion)
    const early = asks && !listed
    expect(shown).toBe(listed || early ? 1 : 0)
    if (shown) {
      expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Which variant is this?')
    }
    if (early && [standing, sourceStanding].includes('unavailable')) {
      expect(container).toHaveTextContent('Status unavailable')
    }
    // The count beside the title is the rows below it, or absent.
    const count = container.querySelector('h2')!.nextElementSibling?.textContent
    expect(count ?? '').toBe(truncated || rows === 0 ? '' : String(rows))
    expect(/\d+ (more )?in Review/.test(container.textContent)).toBe(
      items.includes(reviewItem) && !truncated,
    )
  },
)
