import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { FieldQuestionDto } from '@invimport/contracts'
import type { FieldAnswerCommand } from '#/capture/types'
import { BatchCommandsProvider } from '#/context'
import { batchCommands } from '#/test/batch-commands'
import { deferred } from '#/test/deferred'
import { IDENTITY_IDS, identityBatch } from '#/test/identity-batch'
import { render } from '#/test/render'
import { FieldQuestion } from './FieldQuestion'

const question: FieldQuestionDto = {
  lot_id: IDENTITY_IDS.lot,
  field: 'packaging',
  prompt: 'What is it packed in?',
  step: {
    id: 'packaging',
    prompt: 'What is it packed in?',
    assumption: 'Left blank until answered',
    answer: { kind: 'text' },
  },
  basis: 'a'.repeat(64),
}

describe('FieldQuestion', () => {
  it('sends typed text for the question shown, keeping its row until it is saved', async () => {
    const user = userEvent.setup()
    const answerField = vi.fn<FieldAnswerCommand>(async () => identityBatch())
    const onKept = vi.fn()
    render(
      <BatchCommandsProvider value={batchCommands({ answerField })}>
        <FieldQuestion
          batch={identityBatch()}
          field="packaging"
          asked={{ field: 'packaging', line: 'question' }}
          question={question}
          disabled={false}
          report={vi.fn()}
          onKept={onKept}
        />
      </BatchCommandsProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'Answer Packaging' }))
    await user.type(screen.getByRole('textbox', { name: 'Your answer' }), ' Tube ')
    expect(onKept).toHaveBeenLastCalledWith('packaging', true)
    await user.click(screen.getByRole('button', { name: 'Save answer' }))
    expect(answerField).toHaveBeenCalledExactlyOnceWith({
      lot_id: question.lot_id,
      field: 'packaging',
      basis: question.basis,
      answer: { kind: 'text', text: 'Tube' },
    })
    await waitFor(() => expect(onKept).toHaveBeenLastCalledWith('packaging', false))
  })

  it.each(['saved', 'refused'])(
    'is reported unsaved while a choice is out, until it is %s',
    async (end) => {
      const user = userEvent.setup()
      const reply = deferred<Awaited<ReturnType<FieldAnswerCommand>>>()
      const report = vi.fn()
      const options = [{ id: 'keep', label: 'Keep Reel' }]
      render(
        <BatchCommandsProvider value={batchCommands({ answerField: () => reply.promise })}>
          <FieldQuestion
            batch={identityBatch()}
            field="packaging"
            asked={{ field: 'packaging', line: 'question' }}
            question={{
              ...question,
              step: { ...question.step, answer: { kind: 'choice', options, other: true } },
            }}
            disabled={false}
            report={report}
            onKept={vi.fn()}
          />
        </BatchCommandsProvider>,
      )
      await user.click(screen.getByRole('button', { name: 'Answer Packaging' }))
      expect(report).toHaveBeenLastCalledWith(false)
      await user.click(screen.getByRole('button', { name: 'Keep Reel' }))
      expect(report).toHaveBeenLastCalledWith(true)
      await act(async () => reply.resolve(end === 'saved' ? identityBatch() : false))
      expect(report).toHaveBeenLastCalledWith(false)
    },
  )
})
