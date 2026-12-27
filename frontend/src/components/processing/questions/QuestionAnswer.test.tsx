import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { ProcessingQuestionDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { QuestionAnswer } from './QuestionAnswer'

const question: ProcessingQuestionDto = {
  id: 'q1',
  job_id: 'job',
  attempt_id: 'attempt',
  input_sha256: 'a'.repeat(64),
  revision: '1',
  state: 'open',
  subject_id: 'lot',
  schema_version: 'bench-intake-question/2',
  fields: ['quantity'],
  reason: 'The count is folded.',
  steps: [
    {
      id: 'reels',
      prompt: 'How many reels?',
      assumption: 'Treating it as one reel.',
      answer: { kind: 'number' },
    },
  ],
}
const props = {
  batchId: 'batch',
  captureRevision: '4',
  currentCaptureRevision: '4',
  disabled: false,
  onDirtyChange: vi.fn(),
  answer: vi.fn(),
}

test('a question shows the assumption in use and sends the answer', () => {
  render(<QuestionAnswer question={question} currentQuestion={question} {...props} />)
  expect(
    screen.getByText(/keeps working on this assumption: Treating it as one reel/),
  ).toBeVisible()
  expect(screen.getByRole('button', { name: 'Send answer' })).toBeInTheDocument()
})

test('answers inside the question card, choosing how the number was found', () => {
  render(
    <QuestionAnswer
      question={question}
      currentQuestion={question}
      captureHref="#b/capture"
      {...props}
    />,
  )
  expect(screen.getByRole('group', { name: 'How many reels?' })).toBeVisible()
  const basis = screen.getByRole('group', { name: 'How was it found' })
  expect(within(basis).getByRole('button', { name: 'Counted' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  expect(within(basis).getByRole('button', { name: 'Estimated' })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  expect(screen.getByRole('link', { name: 'Add a photo' })).toHaveAttribute('href', '#b/capture')
})

test('the consequence of answering stays visible beside Submit, with no help popover', () => {
  render(<QuestionAnswer question={question} currentQuestion={question} {...props} />)

  expect(
    screen.getByText(
      'Your answer updates the saved lot or note, and the agent working on it reads it.',
    ),
  ).toBeVisible()
  expect(screen.queryByRole('button', { name: 'About answers' })).not.toBeInTheDocument()
})

test('an answer refused because its question moved on is kept, but isn’t offered again', async () => {
  const user = userEvent.setup()
  const answer = vi.fn().mockRejectedValue(new IntakeRequestError(412, 'stale_question'))
  // Sending checks the answer against its contract, which needs real IDs.
  const sendable = {
    ...question,
    id: '10000000-0000-4000-8000-000000000001',
    attempt_id: '20000000-0000-4000-8000-000000000002',
  }
  render(
    <QuestionAnswer question={sendable} currentQuestion={sendable} {...props} answer={answer} />,
  )
  await user.type(screen.getByRole('textbox'), '380')
  await user.click(screen.getByRole('button', { name: 'Send answer' }))

  expect(await screen.findByText(/This question is superseded/)).toBeVisible()
  expect(screen.getByRole('textbox')).toHaveValue('380')
  expect(screen.queryByText(/the server didn’t answer/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Send answer' })).toBeDisabled()
  expect(answer).toHaveBeenCalledOnce()
})
