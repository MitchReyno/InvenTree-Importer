import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { BatchRecordDto, FieldQuestionDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { batchCommands } from '#/test/batch-commands'
import { IDENTITY_IDS, identityBatch } from '#/test/identity-batch'
import { BatchCommandsProvider } from '#/context'
import type { FieldAnswerCommand } from '#/capture/types'
import type { ExamineField, ExamineRecord } from '#/processing/examine-fields'
import { LotFields } from './LotFields'

const known = { batchId: 'b', observations: [], notes: [] }
const lotId = IDENTITY_IDS.lot
const sources = {
  count: 1,
  kinds: [{ kind: 'photo' as const, count: 1 }],
  entries: [],
  conflict: false,
  conflicting: 0,
  others: [],
}

const value = (
  key: string,
  label: string,
  text: string,
  given: Pick<Extract<ExamineField, { kind: 'value' }>, 'picks'> = {},
): ExamineField => ({
  key,
  label,
  kind: 'value',
  value: text,
  confidence: 'medium',
  sources,
  ...given,
})

const facts = (...fields: ExamineField[]): ExamineRecord => ({
  kind: 'facts',
  proposalId: 'facts-1',
  fields,
})

const stock = (changes: object = {}) =>
  ({
    key: `stock_item:${lotId}`,
    type: 'stock_item',
    label: 'LED 0603 red',
    fields: [],
    part_ids: [],
    lot_ids: [lotId],
    ...changes,
  }) as unknown as BatchRecordDto

const quantityUsed = (used: string, proposal = 'facts-1') => ({
  fields: [
    {
      name: 'quantity',
      value: '500',
      origin: {
        kind: 'estimate',
        step: 'examine',
        proposal_id: proposal,
        used,
        reasons: ['medium'],
      },
    },
  ],
})

const question = (field: FieldQuestionDto['field'], prompt: string): FieldQuestionDto => ({
  lot_id: lotId,
  field,
  prompt,
  step: { id: field, prompt, assumption: 'Left as it is.', answer: { kind: 'text' } },
  basis: 'a'.repeat(64),
})

function show(
  records: ExamineRecord[],
  batchRecords?: BatchRecordDto[],
  questions?: FieldQuestionDto[],
  lockedFor: (source: string) => boolean = () => false,
) {
  const answerField = vi.fn<FieldAnswerCommand>(async () => identityBatch())

  const at = (
    records: ExamineRecord[],
    batchRecords?: BatchRecordDto[],
    questions?: FieldQuestionDto[],
  ) => (
    <BatchCommandsProvider value={batchCommands({ answerField })}>
      <LotFields
        known={known}
        records={records}
        review={{
          batch: identityBatch(),
          lotId,
          records: batchRecords,
          questions,
          save: async () => true,
          lockedFor,
          reportFor: () => () => undefined,
        }}
      />
    </BatchCommandsProvider>
  )

  const view = render(at(records, batchRecords, questions))

  const rerender = (...next: Parameters<typeof at>) => view.rerender(at(...next))

  return { answerField, rerender }
}

describe('LotFields', () => {
  it('groups the lot’s fields, saying when a question is open and why a record is stale', () => {
    show([
      {
        kind: 'identity',
        proposalId: 'i',
        provisional: true,
        fields: [value('maker', 'Manufacturer', 'ST')],
      },
      {
        kind: 'facts',
        proposalId: 'f',
        stale: 'evidence_removed',
        fields: [{ key: 'date_code', label: 'Date code', kind: 'undetermined', why: 'Worn off.' }],
      },
    ])
    const identity = screen.getByRole('group', { name: 'Identity' })
    expect(within(identity).queryByText('Stale')).not.toBeInTheDocument()
    expect(within(identity).getByText('Question open')).toBeVisible()
    expect(within(identity).queryByText('Provisional')).not.toBeInTheDocument()
    expect(
      within(identity).getByRole('button', {
        name: 'Manufacturer: Medium confidence, 1 source. Show details.',
      }),
    ).toBeVisible()
    const stale = screen.getByRole('group', { name: 'Facts' })
    expect(within(stale).getByText('Stale')).toBeVisible()
    expect(stale).toHaveTextContent('Evidence it cited was deleted or left the lot.')
    expect(within(stale).getByText('Worn off.')).toBeVisible()
  })

  it('marks an unconfirmed value, and answers a question under a field it could not read', async () => {
    const user = userEvent.setup()
    const { answerField } = show(
      [
        facts(value('quantity', 'Quantity', '500'), {
          key: 'date_code',
          label: 'Date code',
          kind: 'undetermined',
          why: 'Scratched off.',
        }),
      ],
      [
        stock({
          ...quantityUsed('provisional'),
          asked: [{ field: 'date_code', line: 'question' }],
        }),
      ],
      [question('date_code', 'What date is printed?')],
    )
    expect(screen.getByText('500')).toHaveAttribute('data-used', 'provisional')
    expect(screen.getByText('Unconfirmed')).toBeVisible()
    expect(screen.getByText('Scratched off.')).toBeVisible()
    const line = screen.getByRole('group', { name: 'Date code: Question' })
    expect(within(line).getByText('What date is printed?')).toBeVisible()
    await user.click(within(line).getByRole('button', { name: 'Answer Date code' }))
    await user.type(screen.getByRole('textbox', { name: 'Your answer' }), '2318')
    await user.click(screen.getByRole('button', { name: 'Save answer' }))
    expect(answerField).toHaveBeenCalledWith(
      expect.objectContaining({ field: 'date_code', answer: { kind: 'text', text: '2318' } }),
    )
  })

  it('an answer typed before the batch was archived can still be discarded', async () => {
    const user = userEvent.setup()
    let archived = false
    const lot = [stock({ asked: [{ field: 'date_code', line: 'question' }] })]
    const asked = [question('date_code', 'What date is printed?')]
    const { rerender } = show([facts()], lot, asked, () => archived)
    await user.click(screen.getByRole('button', { name: 'Answer Date code' }))
    await user.type(screen.getByRole('textbox', { name: 'Your answer' }), '2318')
    expect(screen.queryByRole('button', { name: 'Discard my answer' })).not.toBeInTheDocument()

    archived = true
    rerender([facts()], lot, asked)
    expect(screen.getByRole('textbox', { name: 'Your answer' })).toHaveValue('2318')
    expect(screen.getByRole('button', { name: 'Save answer' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Discard my answer' }))
    expect(screen.queryByRole('textbox', { name: 'Your answer' })).not.toBeInTheDocument()
  })

  it('an identity begun before the batch was archived can still be discarded', async () => {
    const user = userEvent.setup()
    let archived = false
    const lot = [stock({ asked: [{ field: 'mpn', line: 'question' }] })]
    const asked = [
      { ...question('mpn', 'Is it LM337T?'), identity: { options: [], mpn: 'LM337T' } },
    ]
    const { rerender } = show([], lot, asked, () => archived)
    await user.click(screen.getByRole('button', { name: 'Answer MPN' }))
    await user.click(screen.getByRole('button', { name: 'Check and answer' }))
    await user.type(screen.getByRole('textbox', { name: 'MPN' }), 'X')

    archived = true
    rerender([], lot, asked)
    expect(screen.getByRole('textbox', { name: 'MPN' })).toHaveValue('LM337TX')
    await user.click(screen.getByRole('button', { name: 'Discard my answer' }))
    expect(screen.queryByRole('textbox', { name: 'MPN' })).not.toBeInTheDocument()
  })

  it('shows a held MPN with its hold, and its question in place', async () => {
    const identity = { mpn: { value: 'LM337T', step: 'examine', proposal_id: 'i', used: 'held' } }
    show(
      [
        {
          kind: 'identity',
          proposalId: 'i',
          fields: [
            value('candidate:0', 'Candidate', 'Regulator', { picks: {} }),
            value('candidate:1', 'Other candidate', 'LM337T · TO-220', {
              picks: { mpn: 'LM337T' },
            }),
          ],
        },
      ],
      [stock({ asked: [{ field: 'mpn', line: 'holds_stages' }], identity })],
      [{ ...question('mpn', 'Is it LM337T?'), identity: { options: [], mpn: 'LM337T' } }],
    )
    expect(screen.getByText('LM337T · TO-220')).toHaveAttribute('data-used', 'held')
    // The first candidate names no part number, so it is neither marked nor asked about.
    expect(screen.getByText('Regulator')).not.toHaveAttribute('data-used')
    const line = screen.getByRole('group', { name: 'MPN: Holds Research and Images' })
    await userEvent.click(within(line).getByRole('button', { name: 'Answer MPN' }))
    const answer = screen.getByRole('group', { name: 'Answer: identity' })
    await userEvent.click(within(answer).getByRole('button', { name: 'Check and answer' }))
    expect(within(answer).getByRole('textbox', { name: 'MPN' })).toHaveValue('LM337T')
  })

  it('marks a manufacturer held when no MPN could be read', () => {
    const maker = { value: 'ST', step: 'examine', proposal_id: 'i', used: 'held' }
    show(
      [
        {
          kind: 'identity',
          proposalId: 'i',
          fields: [value('maker', 'Manufacturer', 'ST', { picks: { manufacturer: 'ST' } })],
        },
      ],
      [
        stock({
          asked: [{ field: 'manufacturer', line: 'holds_stages' }],
          identity: { manufacturer: maker },
        }),
      ],
    )
    expect(screen.getByText('ST')).toHaveAttribute('data-used', 'held')
  })

  it('marks a candidate for the manufacturer the lot kept when Research replaced its MPN', () => {
    const identity = {
      mpn: { value: 'LM337KTT', step: 'research', proposal_id: 'r', used: 'accepted' },
      manufacturer: { value: 'ST', step: 'examine', proposal_id: 'i', used: 'provisional' },
    }
    const picks = { mpn: 'LM337T', manufacturer: 'ST' }
    show(
      [
        {
          kind: 'identity',
          proposalId: 'i',
          fields: [value('candidate:0', 'Candidate', 'ST · LM337T', { picks })],
        },
      ],
      [stock({ identity })],
    )
    expect(screen.getByText('ST · LM337T')).toHaveAttribute('data-used', 'provisional')
  })

  it('opens the identity form under its question, and keeps what is typed when the rows change', async () => {
    const user = userEvent.setup()

    const candidate = (picks: object) => value('candidate:0', 'Candidate', 'Read', { picks })

    const maker = value('maker', 'Manufacturer', 'ST', { picks: { manufacturer: 'ST' } })
    const asked = ['mpn', 'manufacturer'] as const
    const questions = asked.map((field) => ({
      ...question(field, 'Which?'),
      identity: { options: [], mpn: 'LM337T', manufacturer: 'ST' },
    }))
    const lot = [stock({ asked: asked.map((field) => ({ field, line: 'question' })) })]

    const identity = (...fields: ExamineField[]): ExamineRecord[] => [
      { kind: 'identity', proposalId: 'i', fields },
    ]

    const { rerender } = show(
      identity(candidate({ mpn: 'LM337T', manufacturer: 'ST' }), value('nsn', 'NSN', '5962')),
      lot,
      questions,
    )
    await user.click(screen.getByRole('button', { name: 'Answer Manufacturer' }))
    const form = screen.getByRole('group', { name: 'Answer: identity' })
    const following = Node.DOCUMENT_POSITION_FOLLOWING
    expect(form.compareDocumentPosition(screen.getByText('NSN')) & following).toBeTruthy()
    await user.click(within(form).getByRole('button', { name: 'Check and answer' }))
    await user.type(within(form).getByRole('textbox', { name: 'Manufacturer' }), 'M')
    // A newer record gives the maker a row of its own.
    rerender(identity(candidate({ mpn: 'LM337T' }), maker), lot, questions)
    expect(screen.getByRole('textbox', { name: 'Manufacturer' })).toHaveValue('STM')
  })

  it('shows no outcome for a value the lot no longer uses from this record', () => {
    show(
      [facts(value('quantity', 'Quantity', '500'))],
      [stock(quantityUsed('provisional', 'facts-2'))],
    )
    expect(screen.getByText('500')).not.toHaveAttribute('data-used')
  })

  it('keeps a typed quantity when a newer record no longer gives one', async () => {
    const user = userEvent.setup()
    const { rerender } = show(
      [facts(value('quantity', 'Quantity', '500'), value('packaging', 'Packaging', 'Reel'))],
      [stock({ asked: [{ field: 'quantity', line: 'question' }] })],
      [question('quantity', 'How many?')],
    )
    await user.click(screen.getByRole('button', { name: 'Answer Quantity' }))
    await user.type(screen.getByRole('textbox', { name: 'Your answer' }), '480')
    rerender([facts(value('packaging', 'Packaging', 'Reel'))], [stock()], [])
    expect(screen.getByRole('textbox', { name: 'Your answer' })).toHaveValue('480')
  })

  it('keeps a typed answer when a newer record has nothing to list', async () => {
    const user = userEvent.setup()
    const { rerender } = show(
      [
        {
          kind: 'identity',
          proposalId: 'i',
          fields: [value('candidate:0', 'Candidate', 'LM337T', { picks: { mpn: 'LM337T' } })],
        },
      ],
      [stock({ asked: [{ field: 'mpn', line: 'question' }] })],
      [{ ...question('mpn', 'Which?'), identity: { options: [], mpn: 'LM337T' } }],
    )
    await user.click(screen.getByRole('button', { name: 'Answer MPN' }))
    await user.click(screen.getByRole('button', { name: 'Check and answer' }))
    await user.type(screen.getByRole('textbox', { name: 'MPN' }), '-X')
    rerender([], [stock()], [])
    expect(screen.getByRole('textbox', { name: 'MPN' })).toHaveValue('LM337T-X')
    await user.click(screen.getByRole('button', { name: 'Discard my answer' }))
    expect(screen.queryByRole('group', { name: 'Identity' })).toBeNull()
  })

  it('takes no answer while another draft would be lost to its save', async () => {
    show(
      [facts(value('quantity', 'Quantity', '500'))],
      [stock({ asked: [{ field: 'quantity', line: 'holds_approval' }] })],
      [question('quantity', 'How many?')],
      (source) => source === 'question:quantity',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Answer Quantity' }))
    expect(screen.getByRole('textbox', { name: 'Your answer' })).toBeDisabled()
  })
})
