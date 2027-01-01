import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { BatchRecordDto, CaptureSnapshotDto, FieldQuestionDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { figure } from '#/test/question-figures'
import { batchCommands } from '#/test/batch-commands'
import { BatchCommandsProvider } from '#/context'
import type { FieldAnswerCommand } from '#/capture/types'
import { IDENTITY_IDS, identityBatch } from '#/test/identity-batch'
import type { Save } from './draft'
import { RecordFields } from './RecordFields'

const lotId = IDENTITY_IDS.lot
const basis = 'a'.repeat(64)

const record = {
  key: `lot:${lotId}`,
  type: 'stock_item',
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
      <RecordFields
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
    lines: screen.getByRole('table'),
    ask: (shown: FieldQuestionDto[], asked?: BatchRecordDto['asked']) =>
      view.rerender(at(shown, asked)),
  }
}

/** Opens a field's question from the line under its row. */
const openQuestion = (lines: HTMLElement, field: string) =>
  userEvent.click(within(lines).getByRole('button', { name: new RegExp(`^Answer ${field}\\.`) }))

describe('RecordFields', () => {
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
    expect(within(lines).getByText('Holds approval')).toBeTruthy()
    expect(within(lines).getByText('Holds Research and Images')).toBeTruthy()
    expect(within(lines).queryByRole('button', { name: '40' })).toBeNull()
    await openQuestion(lines, 'Quantity')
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
    await openQuestion(lines, 'Quantity')
    expect(within(lines).getByRole('button', { name: 'Save answer' })).toHaveProperty(
      'disabled',
      true,
    )
    await userEvent.type(within(lines).getByRole('textbox', { name: 'Your answer' }), ' 48 ')
    await userEvent.click(within(lines).getByRole('button', { name: 'Save answer' }))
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
    await openQuestion(lines, 'Quantity')
    const input = within(lines).getByRole('textbox', { name: 'Your answer' })
    await userEvent.type(input, '45')
    expect(report).toHaveBeenLastCalledWith(true)
    // It can't be closed over the unsaved answer.
    expect(within(lines).queryByRole('button', { name: /^Answer Quantity/ })).toBeNull()
    // A refused answer keeps what was typed.
    await userEvent.click(within(lines).getByRole('button', { name: 'Save answer' }))
    expect(input).toHaveValue('45')
    expect(report).toHaveBeenLastCalledWith(true)
    answerField.mockResolvedValueOnce(identityBatch())
    await userEvent.click(within(lines).getByRole('button', { name: 'Save answer' }))
    expect(within(lines).queryByRole('textbox')).toBeNull()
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
    await openQuestion(lines, 'MPN')
    const form = within(lines).getByRole('group', { name: 'Answer: identity' })
    await userEvent.click(within(form).getByRole('button', { name: 'Check and answer' }))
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

  it('opens the identity form under the line that was chosen', async () => {
    const step = {
      id: 'mpn',
      prompt: 'Which?',
      assumption: 'Held until answered.',
      answer: { kind: 'text' as const },
    }
    const mpn = { ...question(step), field: 'mpn' as const, identity: { options: [], mpn: 'AB1' } }
    const maker = { ...mpn, field: 'manufacturer' as const }
    const { lines, ask } = show([mpn, maker])
    ask(
      [mpn, maker],
      [
        { field: 'mpn', line: 'holds_stages' },
        { field: 'manufacturer', line: 'holds_stages' },
      ],
    )
    for (const [field, other] of [
      ['MPN', 'Manufacturer'],
      ['Manufacturer', 'MPN'],
    ]) {
      await openQuestion(lines, field)
      const form = within(lines).getByRole('group', { name: 'Answer: identity' })

      const line = (name: string) =>
        within(lines).getByRole('button', { name: new RegExp(`^Answer ${name}`) })

      expect(line(field).parentElement).toContainElement(form)
      expect(line(other).parentElement).not.toContainElement(form)
      await userEvent.click(line(field))
    }
  })

  it('keeps a typed answer whose question closed, and cannot send it', async () => {
    const asked = question({
      id: 'quantity',
      prompt: 'How many?',
      assumption: 'Held until answered.',
      answer: { kind: 'number' },
    })
    const { answerField, lines, ask } = show([asked])
    await openQuestion(lines, 'Quantity')
    await userEvent.type(within(lines).getByRole('textbox', { name: 'Your answer' }), '45')
    ask([], [])
    expect(within(lines).getByRole('textbox', { name: 'Your answer' })).toHaveValue('45')
    expect(within(lines).getByRole('button', { name: 'Save answer' })).toBeDisabled()
    await userEvent.click(within(lines).getByRole('button', { name: 'Discard my answer' }))
    expect(answerField).not.toHaveBeenCalled()
    // With nothing asked and nothing unsaved there is no row to keep.
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('holds a typed answer when its question changes, until the operator has checked it', async () => {
    const asked = question({
      id: 'quantity',
      prompt: 'How many?',
      assumption: 'Held until answered.',
      answer: { kind: 'number' },
    })
    const { answerField, lines, ask } = show([asked])
    await openQuestion(lines, 'Quantity')
    await userEvent.type(within(lines).getByRole('textbox', { name: 'Your answer' }), '45')
    const newer = 'b'.repeat(64)
    ask([{ ...asked, basis: newer }])
    const answer = within(lines).getByRole('button', { name: 'Save answer' })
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
    await openQuestion(lines, 'Quantity')
    await userEvent.type(within(lines).getByRole('textbox', { name: 'Something else' }), '45')
    await userEvent.click(within(lines).getByRole('button', { name: 'Save answer' }))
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

  it('opens a question while the record is read-only, but takes no answer', async () => {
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
    await openQuestion(lines, 'Quantity')
    const form = within(lines).getByRole('group', { name: 'Answer: Quantity' })
    for (const button of within(form).getAllByRole('button')) {
      expect(button).toHaveProperty('disabled', true)
    }
    expect(within(lines).queryByRole('textbox')).toBeNull()
  })

  it('answers MPN and manufacturer together, in one form either line opens', async () => {
    const identity = (field: 'mpn' | 'manufacturer'): FieldQuestionDto => ({
      lot_id: lotId,
      field,
      prompt: 'Which?',
      step: { id: field, prompt: 'Which?', assumption: 'Held.', answer: { kind: 'text' } },
      basis: 'c'.repeat(64),
    })

    const { lines, ask } = show()
    ask(
      [identity('mpn'), identity('manufacturer')],
      [
        { field: 'mpn', line: 'holds_stages' },
        { field: 'manufacturer', line: 'question' },
      ],
    )
    expect(within(lines).queryByRole('group', { name: 'Answer: identity' })).toBeNull()
    await openQuestion(lines, 'Manufacturer')
    expect(within(lines).getAllByRole('group', { name: 'Answer: identity' })).toHaveLength(1)
    await openQuestion(lines, 'MPN')
    expect(within(lines).queryByRole('group', { name: 'Answer: identity' })).toBeNull()
  })
})

const sources = {
  count: 1,
  kinds: [{ kind: 'photo', count: 1 }],
  entries: [],
  conflict: false,
  conflicting: 0,
  others: [],
}

const showRecord = (
  changes: Partial<BatchRecordDto>,
  records: BatchRecordDto[] = [],
  questions: FieldQuestionDto[] = [],
) =>
  render(
    <BatchCommandsProvider value={batchCommands()}>
      <RecordFields
        batch={identityBatch()}
        record={{ ...record, asked: undefined, ...changes }}
        records={records}
        questions={questions}
        save={async () => true}
        disabled={false}
        reportFor={() => () => undefined}
      />
    </BatchCommandsProvider>,
  )

const row = (name: string) => screen.getByRole('row', { name: `${name} as saved` })

describe('RecordFields by outcome', () => {
  it('marks a provisional value apart from its text, and says why in its popover', async () => {
    showRecord({
      fields: [
        {
          name: 'condition',
          value: 'New, unused',
          origin: {
            kind: 'step',
            step: 'examine',
            proposal_id: lotId,
            confidence: 'medium',
            sources,
            used: 'provisional',
            reasons: ['medium', 'conflict'],
            blocks: true,
          },
        },
      ] as BatchRecordDto['fields'],
    })
    const value = within(row('Condition')).getByText('New, unused')
    // The mark is style alone, so copying the value takes nothing else.
    expect(value).toHaveAttribute('data-used', 'provisional')
    expect(value).toHaveTextContent(/^New, unused$/)
    expect(within(row('Condition')).getByText('Unconfirmed')).toBeVisible()
    await userEvent.click(within(row('Condition')).getByRole('button', { name: /Medium/ }))
    expect(
      screen.getByText(
        'Unconfirmed because its confidence is Medium and its sources conflict. Confirm or replace it before approving the lot.',
      ),
    ).toBeVisible()
  })

  it('says a value that does not block is not imported unless confirmed', async () => {
    showRecord({
      type: 'parameter',
      fields: [
        {
          name: 'value',
          value: 'SOD-123',
          origin: {
            kind: 'step',
            step: 'research',
            proposal_id: lotId,
            confidence: 'medium',
            sources,
            used: 'provisional',
            reasons: ['medium'],
          },
        },
      ] as BatchRecordDto['fields'],
    })
    await userEvent.click(within(row('Value')).getByRole('button', { name: /Medium/ }))
    expect(screen.getByText(/Not imported unless confirmed\./)).toBeVisible()
  })

  it('shows a held value muted in its own row, with the hold under it', () => {
    showRecord({
      fields: [{ name: 'quantity', value: null, origin: { kind: 'operator' } }],
      asked: [{ field: 'quantity', line: 'holds_approval' }],
      proposed_values: [
        {
          field: 'quantity',
          label: 'Quantity',
          value: '50',
          step: 'examine',
          state: 'proposed',
          confirm: null,
          confidence: 'low',
          sources,
          used: 'held',
        },
      ] as BatchRecordDto['proposed_values'],
    })
    expect(within(row('Quantity')).getByText('50')).toHaveAttribute('data-used', 'held')
    expect(within(row('Quantity')).queryByText('Unconfirmed')).toBeNull()
    expect(within(row('Quantity')).getByRole('button', { name: /Low/ })).toBeVisible()
    expect(screen.getByText('Holds approval')).toBeVisible()
    expect(screen.queryByText('Question')).toBeNull()
  })

  const identityValue = (value: string, use: object) => ({
    value,
    step: 'examine',
    proposal_id: lotId,
    confidence: 'low',
    sources,
    ...use,
  })

  it('gives a held MPN its own row, with its line under it and the agent’s reason', async () => {
    showRecord({
      asked: [{ field: 'mpn', line: 'holds_stages' }],
      identity: {
        mpn: identityValue('LTST-C191KRKT', {
          used: 'held',
          stated_reason: 'Half the label is torn',
        }),
        manufacturer: identityValue('Lite-On', { used: 'held', waits_on: 'mpn' }),
      } as unknown as BatchRecordDto['identity'],
    })
    expect(within(row('MPN')).getByText('LTST-C191KRKT')).toHaveAttribute('data-used', 'held')
    expect(within(row('Manufacturer')).getByText('Lite-On')).toBeVisible()
    expect(row('MPN').nextElementSibling).toHaveTextContent('Holds Research and Images')
    await userEvent.click(within(row('MPN')).getByRole('button', { name: /Low/ }))
    expect(
      screen.getByText('Half the label is torn. Not used until its question is answered.'),
    ).toBeVisible()
  })

  it('lists an unconfirmed MPN that stops approval unasked, and links to where it is confirmed', () => {
    const part = { ...record, key: 'part:p-1', type: 'part' } as BatchRecordDto
    const use = { confidence: 'medium', used: 'provisional', reasons: ['medium'], blocks: true }
    const identity = {
      mpn: identityValue('LTST-C191KRKT', use),
    } as unknown as BatchRecordDto['identity']
    showRecord({ identity }, [part])
    expect(within(row('MPN')).getByText('Unconfirmed')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Confirm it on the lot’s Part' })).toHaveAttribute(
      'href',
      expect.stringMatching(/review\/records\/part\/p-1$/),
    )
  })

  it('lists no identity the lot’s Part already takes', () => {
    showRecord({
      identity: {
        mpn: identityValue('LTST-C191KRKT', { confidence: 'high', used: 'accepted' }),
      } as unknown as BatchRecordDto['identity'],
    })
    expect(screen.queryByRole('row', { name: 'MPN as saved' })).toBeNull()
  })

  it('shows a question’s pictures from the record that gave them', async () => {
    const asked = question({
      id: 'date_code',
      prompt: 'Which date?',
      assumption: 'Left blank.',
      answer: { kind: 'text' },
    })
    const proposal = 'd6e1a4f2-90b7-4c51-8f0e-3c5b7a9d1e22'
    const pictured = { ...figure(1), proposal_id: proposal, index: 2 }
    showRecord(
      { asked: [{ field: 'date_code', line: 'holds_approval' }] },
      [],
      [{ ...asked, field: 'date_code', figures: [pictured] }],
    )
    await openQuestion(screen.getByRole('table'), 'Date code')
    // Another picture was removed, so this one keeps its place in the record.
    const pictures = screen.getByRole('group', { name: 'Picture for this question' })
    expect(pictures.querySelector('img')).toHaveAttribute(
      'src',
      expect.stringContaining(`/proposals/${proposal}/figures/date_code/2/view`),
    )
  })
})

it('a number the app made up is shown as a placeholder, and said not to be the supplier’s', () => {
  const sku = (value: string) => {
    const field = { name: 'sku', value, origin: { kind: 'operator' } }
    const supplierPart = { ...record, type: 'supplier_part', asked: [], fields: [field] }
    return render(
      <BatchCommandsProvider value={batchCommands({})}>
        <RecordFields
          batch={identityBatch()}
          record={supplierPart as unknown as BatchRecordDto}
          save={vi.fn()}
          disabled={false}
          reportFor={() => vi.fn()}
        />
      </BatchCommandsProvider>,
    )
  }

  const own = sku('M-144')
  expect(own.container).toHaveTextContent('M-144')
  expect(own.container).not.toHaveTextContent('Placeholder')
  own.unmount()
  expect(sku('NO-SKU-1A2B3C4D').container).toHaveTextContent(
    /NO-SKU-1A2B3C4D \(Placeholder\).*the supplier gave no number/,
  )
})
