import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { BatchAttentionDto } from '@invimport/contracts'
import { batchHref } from '#/navigation/batch-route'
import type { ProcessingSource } from '#/processing/source'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { NeedsYouCard } from './NeedsYouCard'

type Question = ProcessingSource['questions'][number]

function show(questions: Partial<Question>[], unavailable = false) {
  // The card reads only the source's questions.
  const source = { questions } as unknown as ProcessingSource

  return render(<NeedsYouCard batchId={H.batch} unavailable={unavailable} source={source} />)
    .container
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
  expect(show([question], true)).toHaveTextContent('Agent questions are shown.')
  const none = show([], true)
  expect(none).toHaveTextContent(/so Review and Changes items are not listed\.$/)
})

test('once read, the counted items replace the agents’ own', () => {
  // The list reads only the items.
  const attention = { items: [] as unknown[] } as BatchAttentionDto
  const source = { questions: [question] } as unknown as ProcessingSource
  const { container } = render(
    <NeedsYouCard batchId={H.batch} attention={attention} unavailable source={source} />,
  )

  expect(container).toHaveTextContent(/^Nothing needs you\.$/)
})

test('a read under way says it is updating', () => {
  expect(show([])).toHaveTextContent(/^Updating…$/)
})
