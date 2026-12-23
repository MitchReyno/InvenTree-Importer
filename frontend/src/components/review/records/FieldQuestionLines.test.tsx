import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { BatchRecordDto, CaptureSnapshotDto, FieldQuestionDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { batchCommands } from '#/test/batch-commands'
import { BatchCommandsProvider } from '#/context'
import type { FieldAnswerCommand } from '#/capture/types'
import { IDENTITY_IDS, identityBatch } from '#/test/identity-batch'
import type { Save } from './draft'
import { FieldQuestionLines } from './FieldQuestionLines'

const lotId = IDENTITY_IDS.lot
const basis = 'a'.repeat(64)

const record = {
  key: `lot:${lotId}`,
  type: 'stock',
  label: 'Crystal tray',
  state: 'ready',
  target: null,
  fields: [],
  part_ids: [],
  lot_ids: [lotId],
  asked: [
    { field: 'quantity', line: 'holds_approval' },
    { field: 'mpn', line: 'holds_stages' },
  ],
} as unknown as BatchRecordDto

const question = (step: FieldQuestionDto['step']): FieldQuestionDto => ({
  lot_id: lotId,
  field: 'quantity',
  prompt: 'How many crystals are in the tray?',
  step,
  basis,
})

function show(
  questions?: FieldQuestionDto[],
  disabled = false,
  batch: CaptureSnapshotDto = identityBatch(),
) {
  const answerField = vi.fn<FieldAnswerCommand>(async () => false)
  const save = vi.fn<Save>(async () => true)
  const report = vi.fn<(dirty: boolean) => void>()

  const reportFor = () => report

  const at = (shown?: FieldQuestionDto[], asked = record.asked) => (
    <BatchCommandsProvider value={batchCommands({ answerField })}>
      <FieldQuestionLines
        batch={batch}
        record={{ ...record, asked }}
        questions={shown}
        save={save}
        disabled={disabled}
        reportFor={reportFor}
      />
    </BatchCommandsProvider>
  )

  const view = render(at(questions))

  return {
    answerField,
    save,
    report,
    lines: screen.getByRole('list', { name: 'Open questions' }),
    ask: (shown: FieldQuestionDto[], asked?: BatchRecordDto['asked']) =>
      view.rerender(at(shown, asked)),
  }
}

describe('FieldQuestionLines', () => {
  it('shows each asked field’s question and what it holds, and answers a choice as shown', async () => {
    const { answerField, lines } = show([
      question({
        id: 'quantity',
        prompt: 'How many?',
        assumption: 'Held until answered.',
        answer: {
          kind: 'choice',
          options: [
            { id: 'opt-0', label: '50' },
            { id: 'opt-1', label: '40' },
          ],
          other: true,
        },
      }),
    ])
    expect(within(lines).getByText('How many crystals are in the tray?')).toBeTruthy()
    expect(within(lines).getByText('Approval waits for this answer.')).toBeTruthy()
    expect(within(lines).getByText('Research and Images wait for this answer.')).toBeTruthy()
    await userEvent.click(within(lines).getByRole('button', { name: '40' }))
    expect(answerField).toHaveBeenCalledWith({
      lot_id: lotId,
      field: 'quantity',
      basis,
      answer: { kind: 'choice', option_id: 'opt-1' },
    })
  })

  it('answers a number question with the typed value', async () => {
    const { answerField, lines } = show([
      question({
        id: 'quantity',
        prompt: 'How many?',
        assumption: 'Held until answered.',
        answer: { kind: 'number' },
      }),
    ])
    expect(within(lines).getByRole('button', { name: 'Answer' })).toHaveProperty('disabled', true)
    await userEvent.type(within(lines).getByRole('textbox', { name: 'Your answer' }), ' 48 ')
    await userEvent.click(within(lines).getByRole('button', { name: 'Answer' }))
    expect(answerField).toHaveBeenCalledWith({
      lot_id: lotId,
      field: 'quantity',
      basis,
      answer: { kind: 'number', value: '48' },
    })
  })

  it('is unsaved while an answer is typed, until it is saved', async () => {
    const { answerField, report, lines } = show([
      question({
        id: 'quantity',
        prompt: 'How many?',
        assumption: 'Held until answered.',
        answer: { kind: 'number' },
      }),
    ])
    const input = within(lines).getByRole('textbox', { name: 'Your answer' })
    await userEvent.type(input, '45')
    expect(report).toHaveBeenLastCalledWith(true)
    // A refused answer keeps what was typed.
    await userEvent.click(within(lines).getByRole('button', { name: 'Answer' }))
    expect(input).toHaveValue('45')
    expect(report).toHaveBeenLastCalledWith(true)
    answerField.mockResolvedValueOnce(identityBatch())
    await userEvent.click(within(lines).getByRole('button', { name: 'Answer' }))
    expect(input).toHaveValue('')
    expect(report).toHaveBeenLastCalledWith(false)
  })

  it('keeps an unsaved identity answer when one of its two questions closes', async () => {
    const step = {
      id: 'mpn',
      prompt: 'Which?',
      assumption: 'Held until answered.',
      answer: { kind: 'text' as const },
    }
    const mpn = { ...question(step), field: 'mpn' as const, identity: { options: [], mpn: 'AB1' } }
    const maker = { ...mpn, field: 'manufacturer' as const }
    const both = [
      { field: 'mpn' as const, line: 'holds_stages' as const },
      { field: 'manufacturer' as const, line: 'holds_stages' as const },
    ]
    const { lines, ask, report } = show([mpn, maker])
    ask([mpn, maker], both)
    const form = within(lines).getByRole('group', { name: 'Answer: identity' })
    await userEvent.click(within(form).getByRole('button', { name: 'Answer' }))
    await userEvent.type(within(form).getByRole('textbox', { name: 'MPN' }), '-X')

    // Examine is now sure of the MPN, so only the manufacturer is still asked.
    ask([{ ...maker, basis: 'c'.repeat(64) }], [both[1]])
    expect(within(lines).getByRole('textbox', { name: 'MPN' })).toHaveValue('AB1-X')
    expect(report).toHaveBeenLastCalledWith(true)
    expect(within(lines).getByRole('button', { name: 'Confirm identity' })).toBeDisabled()

    // Then of both: the answer stays until the operator discards it.
    ask([], [])
    expect(within(lines).getByRole('textbox', { name: 'MPN' })).toHaveValue('AB1-X')
    await userEvent.click(within(lines).getByRole('button', { name: 'Discard my answer' }))
    expect(report).toHaveBeenLastCalledWith(false)
    expect(within(lines).queryByRole('group', { name: 'Answer: identity' })).toBeNull()
  })

  it('keeps a typed answer whose question closed, and cannot send it', async () => {
    const asked = question({
      id: 'quantity',
      prompt: 'How many?',
      assumption: 'Held until answered.',
      answer: { kind: 'number' },
    })
    const { answerField, lines, ask } = show([asked])
    await userEvent.type(within(lines).getByRole('textbox', { name: 'Your answer' }), '45')
    ask([], [])
    expect(within(lines).getByRole('textbox', { name: 'Your answer' })).toHaveValue('45')
    expect(within(lines).getByRole('button', { name: 'Answer' })).toBeDisabled()
    await userEvent.click(within(lines).getByRole('button', { name: 'Discard my answer' }))
    expect(answerField).not.toHaveBeenCalled()
    // With nothing asked and nothing unsaved there is no list to read.
    expect(screen.queryByRole('list', { name: 'Open questions' })).toBeNull()
  })

  it('holds a typed answer when its question changes, until the operator has checked it', async () => {
    const asked = question({
      id: 'quantity',
      prompt: 'How many?',
      assumption: 'Held until answered.',
      answer: { kind: 'number' },
    })
    const { answerField, lines, ask } = show([asked])
    await userEvent.type(within(lines).getByRole('textbox', { name: 'Your answer' }), '45')
    const newer = 'b'.repeat(64)
    ask([{ ...asked, basis: newer }])
    const answer = within(lines).getByRole('button', { name: 'Answer' })
    expect(answer).toBeDisabled()
    await userEvent.click(within(lines).getByRole('button', { name: 'I’ve checked my answer' }))
    await userEvent.click(answer)
    expect(answerField).toHaveBeenCalledWith(
      expect.objectContaining({ basis: newer, answer: { kind: 'number', value: '45' } }),
    )
  })

  it('sends something else typed for a quantity as a number', async () => {
    const { answerField, lines } = show([
      question({
        id: 'quantity',
        prompt: 'How many?',
        assumption: 'Held until answered.',
        answer: {
          kind: 'choice',
          options: [
            { id: '0', label: '50' },
            { id: '1', label: '40' },
          ],
          other: true,
        },
      }),
    ])
    await userEvent.type(within(lines).getByRole('textbox', { name: 'Something else' }), '45')
    await userEvent.click(within(lines).getByRole('button', { name: 'Answer' }))
    expect(answerField).toHaveBeenCalledWith(
      expect.objectContaining({ answer: { kind: 'number', value: '45' } }),
    )
  })

  it('offers no Answer before the questions are read', () => {
    const unread = show()
    expect(within(unread.lines).getAllByText('A question about this value is open.')).toHaveLength(
      2,
    )
    expect(within(unread.lines).queryByRole('button')).toBeNull()
  })

  it('disables Answer while the record is read-only', () => {
    const { lines } = show(
      [
        question({
          id: 'quantity',
          prompt: 'How many?',
          assumption: 'Held until answered.',
          answer: {
            kind: 'choice',
            options: [
              { id: 'a', label: '50' },
              { id: 'b', label: '40' },
            ],
            other: false,
          },
        }),
      ],
      true,
    )
    for (const button of within(lines).getAllByRole('button')) {
      expect(button).toHaveProperty('disabled', true)
    }
    expect(within(lines).queryByRole('textbox')).toBeNull()
  })

  it('answers MPN and manufacturer together, once', () => {
    const identity = (field: 'mpn' | 'manufacturer'): FieldQuestionDto => ({
      lot_id: lotId,
      field,
      prompt: 'Which?',
      step: { id: field, prompt: 'Which?', assumption: 'Held.', answer: { kind: 'text' } },
      basis: 'c'.repeat(64),
    })

    const { lines } = show([identity('mpn'), identity('manufacturer')])
    expect(within(lines).getAllByRole('group', { name: 'Answer: identity' })).toHaveLength(1)
  })
})
