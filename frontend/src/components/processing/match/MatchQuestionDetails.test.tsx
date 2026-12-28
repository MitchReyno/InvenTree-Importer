import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { MatchQuestionDto } from '@invimport/contracts'
import { batchHref } from '#/navigation/batch-route'
import { matchQuestion } from '#/test/match'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { MatchQuestionDetails } from './MatchQuestionDetails'

const show = (question: MatchQuestionDto, source?: string) =>
  render(<MatchQuestionDetails question={question} lot="Packet A" source={source} />).container

test('a question quotes its lot, its candidates and the agents’ notes', () => {
  const container = show(
    matchQuestion({
      notes: [
        { stage: 'examine', kind: 'alias', text: 'Also sold as LM358AN' },
        { stage: 'research', kind: 'negative', text: 'Not the SMD part' },
      ],
    }),
    'from Examine',
  )

  expect(container).toHaveTextContent(/^Packet A · from Examine/)
  expect(screen.getByRole('list', { name: 'Candidates' })).toHaveTextContent('IC-1')
  expect(container).toHaveTextContent('Examine: “Also sold as LM358AN”')
  expect(container).toHaveTextContent('Research: “Not the SMD part”')
})

const contribution = (hit: MatchQuestionDto['contribution']) =>
  matchQuestion({ kind: 'contribution', candidates: [], contribution: hit })

test('an earlier contribution links its run when it may be read', () => {
  const run = '91000000-0000-4000-8000-000000000001'
  show(contribution({ readable: true, run_id: run, batch_id: H.batch, stock: 'created' }))

  expect(screen.queryByRole('list', { name: 'Candidates' })).toBeNull()
  expect(
    screen.getByRole('link', { name: 'Open the earlier run in Changes › Added' }),
  ).toHaveAttribute('href', batchHref(H.batch, { tab: 'changes', view: 'added', runId: run }))
})

test('one that may not be read is told of without a link', () => {
  expect(show(contribution({ readable: false }))).toHaveTextContent(
    'This lot’s contribution was already approved.',
  )
  expect(screen.queryByRole('link')).toBeNull()
})
