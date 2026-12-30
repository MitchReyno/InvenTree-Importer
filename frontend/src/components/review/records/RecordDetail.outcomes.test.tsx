import { AGENT_LOT, EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { BatchRecordDto, CaptureSnapshotDto, LotRoundDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { batchCommands } from '#/test/batch-commands'
import { flagsClient, problemFlag } from '#/test/lot-flags'
import { BatchCommandsProvider, type BatchCommands } from '#/context'
import type { FieldAnswerCommand } from '#/capture/types'
import { RecordDetail } from './RecordDetail'

const context = '0b6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03'

const id = (n: number) => `0b6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

const lotId = id(101)

const category = {
  id: id(901),
  model: 'category',
  pk: '81',
  target_context_id: context,
  label: 'Crystals',
  observed_at: '2026-12-01T00:00:00.000Z',
  mapping: { kind: 'category' },
}

const batch = {
  ...EMPTY_CAPTURE,
  id: id(1),
  title: 'Bench drawer',
  revision: '9',
  archived: false,
  target_context_id: context,
  defaults: { location: { mode: 'unset' } },
  parts: [],
  lots: [
    {
      ...AGENT_LOT,
      id: lotId,
      label: 'Crystal tray',
      revision: '1',
      contribution_key: id(201),
      part_subject_id: null,
      quantity: { mode: 'inherit' },
      location: { mode: 'inherit' },
    },
  ],
  observations: [category],
  notes: [],
  selections: [],
} as unknown as CaptureSnapshotDto

const lot = (record: Partial<BatchRecordDto>) =>
  ({
    key: `lot:${lotId}`,
    type: 'stock_item',
    label: 'Crystal tray',
    state: 'ready',
    target: null,
    fields: [],
    part_ids: [],
    lot_ids: [lotId],
    ...record,
  }) as unknown as BatchRecordDto

const estimate = (used: 'accepted' | 'provisional') => ({
  name: 'quantity',
  value: '50',
  origin: {
    kind: 'estimate',
    step: 'examine',
    proposal_id: id(700),
    used,
    ...(used === 'provisional' ? { blocks: true } : {}),
  },
})

function show(record: BatchRecordDto, extra: Partial<Parameters<typeof RecordDetail>[0]> = {}) {
  const commands = batchCommands({ answerField: vi.fn<FieldAnswerCommand>(async () => false) })
  const save = vi.fn(async () => true)
  render(
    <BatchCommandsProvider value={commands}>
      <RecordDetail
        batch={batch}
        record={record}
        save={save}
        disabled={false}
        reportFor={() => () => undefined}
        {...extra}
      />
    </BatchCommandsProvider>,
  )
  return { answerField: commands.answerField as BatchCommands['answerField'], save }
}

const row = (name: string) => screen.getByRole('row', { name: new RegExp(`^${name} as saved`) })

describe('a record’s values by their outcome', () => {
  it('shows an accepted value as used, with no prompt to accept or confirm it', async () => {
    show(lot({ fields: [estimate('accepted')] } as Partial<BatchRecordDto>))
    expect(within(row('Quantity')).queryByText('Unconfirmed')).toBeNull()
    await userEvent.click(within(row('Quantity')).getByRole('button', { name: /Source/ }))
    expect(screen.getByText(/used as the quantity/)).toBeTruthy()
    expect(screen.queryByText(/accept or replace/)).toBeNull()
  })

  it('names the source of a value its session kept', () => {
    const kept = { proposal_id: id(710), kept_from: id(700), step: 'research', job_id: id(300) }
    show(lot({ kept_outputs: [kept] } as Partial<BatchRecordDto>))
    expect(screen.getByRole('note')).toHaveTextContent(
      'Research kept some of these values from its earlier output',
    )
  })

  it('shows an accepted quantity’s level and sources', () => {
    const field = estimate('accepted')
    const sources = {
      count: 1,
      kinds: [{ kind: 'photo', count: 1 }],
      entries: [],
      conflict: false,
      conflicting: 0,
      others: [],
    }
    show(
      lot({
        fields: [{ ...field, origin: { ...field.origin, confidence: 'high', sources } }],
      } as unknown as Partial<BatchRecordDto>),
    )
    expect(within(row('Quantity')).getByRole('button', { name: /High/ })).toBeVisible()
  })

  it('marks a provisional value Unconfirmed, and says to confirm or replace it', async () => {
    show(lot({ fields: [estimate('provisional')] } as Partial<BatchRecordDto>))
    expect(within(row('Quantity')).getByText('Unconfirmed')).toBeTruthy()
    await userEvent.click(within(row('Quantity')).getByRole('button', { name: /Source/ }))
    expect(screen.getByText(/Unconfirmed\. Confirm or replace it before approving/)).toBeTruthy()
  })

  it('marks proposed values held or unconfirmed by how they are used', () => {
    show(
      lot({
        proposed_values: [
          {
            field: 'packaging',
            label: 'Packaging',
            value: 'Tube',
            step: 'examine',
            proposal_id: id(700),
            state: 'proposed',
            confirm: null,
            used: 'provisional',
            reasons: ['medium'],
            blocks: true,
          },
          {
            field: 'condition',
            label: 'Condition',
            value: 'Used',
            step: 'examine',
            proposal_id: id(700),
            state: 'proposed',
            confirm: null,
            used: 'held',
            reasons: ['low'],
          },
        ],
      } as Partial<BatchRecordDto>),
    )
    const section = screen.getByRole('region', { name: 'Proposed values' })
    const packaging = within(section).getByRole('listitem', { name: 'Packaging: Tube' })
    expect(within(packaging).getByText('Unconfirmed')).toBeTruthy()
    const condition = within(section).getByRole('listitem', { name: 'Condition: Used' })
    expect(within(condition).getByText('Held for an answer')).toBeTruthy()
    expect(within(condition).getByText(/Not used until its question is answered/)).toBeTruthy()
  })
})

describe('a company only an accepted agent value uses', () => {
  it('has no bulk edit, and says where to replace it', () => {
    show({
      ...lot({}),
      key: 'company:manufacturer:61',
      type: 'company',
      label: 'Lite-On',
      mapped: { model: 'company', pk: '61' },
    } as unknown as BatchRecordDto)
    expect(screen.getByText(/Open its Part to confirm or replace it/)).toBeVisible()
    expect(screen.queryByRole('combobox', { name: 'Use another manufacturer' })).toBeNull()
  })
})

describe('starting the Part an agent-made lot proposes', () => {
  const spec = {
    name: 'HC-49 16 MHz crystal',
    category: {
      observation_id: id(901),
      target_context_id: context,
      model: 'category',
      pk: '81',
    },
    parameters: [],
    manufacturer: null,
    supplier: null,
    tags: [],
  }
  const proposedPart = {
    key: `part:proposed:${lotId}`,
    type: 'part',
    label: 'HC-49 16 MHz crystal',
    state: 'choose',
    target: null,
    fields: [],
    part_ids: [],
    lot_ids: [lotId],
    decision: { code: 'part_choice_required', detail: 'Confirm the proposed Part.' },
    confirm_all: { kind: 'start_part', label: spec.name, spec, lot_ids: [lotId] },
  } as unknown as BatchRecordDto

  it('prefills the form from the proposal and starts the Part for the lot', async () => {
    const { save } = show(proposedPart)
    expect(screen.getByRole('textbox', { name: 'New Part name' })).toHaveProperty(
      'value',
      'HC-49 16 MHz crystal',
    )
    await userEvent.clear(screen.getByRole('textbox', { name: 'New Part name' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'New Part name' }), 'HC-49 crystal')
    await userEvent.click(screen.getByRole('button', { name: 'Start a new Part' }))
    expect(save).toHaveBeenCalledWith({
      kind: 'start_part',
      label: 'HC-49 crystal',
      spec: { ...spec, name: 'HC-49 crystal' },
      lot_ids: [lotId],
    })
  })

  it('prefills an identity answer with the category the lot’s Part record proposes', async () => {
    const asked = lot({ asked: [{ field: 'mpn', line: 'question' }] } as Partial<BatchRecordDto>)
    show(asked, {
      records: [asked, proposedPart],
      questions: [
        {
          lot_id: lotId,
          field: 'mpn',
          prompt: 'Which MPN?',
          step: { id: 'mpn', prompt: 'Which MPN?', assumption: 'None', answer: { kind: 'text' } },
          identity: { options: [], mpn: 'ABM3' },
          basis: 'a'.repeat(64),
        },
      ],
    })
    await userEvent.click(screen.getByRole('button', { name: /^Answer MPN/ }))
    const answer = screen.getByRole('group', { name: 'Answer: identity' })
    await userEvent.click(within(answer).getByRole('button', { name: 'Check and answer' }))
    expect(within(answer).getByRole('textbox', { name: 'MPN' })).toHaveValue('ABM3')
    expect(within(answer).getByText('Crystals')).toBeVisible()
  })

  it('leaves the category to choose when the proposal has none observed', () => {
    show({
      ...proposedPart,
      confirm_all: undefined,
    } as unknown as BatchRecordDto)
    expect(screen.getByRole('textbox', { name: 'New Part name' })).toHaveProperty('value', '')
    expect(screen.getByRole('button', { name: 'Start a new Part' })).toHaveProperty(
      'disabled',
      true,
    )
  })
})

describe('what agents flagged on the lot', () => {
  it('says on the lot’s own record what its last round did', () => {
    const round = {
      round_number: '1',
      run_id: null,
      outcome: 'not_made',
      rejected: true,
      refused_fields: ['purchase_price_currency'],
      live: false,
    } satisfies LotRoundDto
    show(lot({}), { rounds: new Map([[lotId, round]]) })

    const said = (_: string, element: Element | null) =>
      element?.textContent ===
      'Round 1 didn’t add this lot: InvenTree refused its currency. Correct it in Records, then prepare again.'

    expect(screen.getAllByText(said).length).toBeGreaterThan(0)
  })

  it.each([
    [
      'unknown',
      'It isn’t known yet whether round 1 added this lot. That round shows what can settle it.',
    ],
    [
      'gone',
      /^Round 1 sent this lot to InvenTree, and its stock item has been deleted there since\./,
    ],
  ] as const)('says once on a New lot’s record that its round is %s', (outcome, text) => {
    const round = { round_number: '1', run_id: null, outcome, live: true } satisfies LotRoundDto
    show(lot({ state: 'new' }), { rounds: new Map([[lotId, round]]) })

    expect(screen.getByText('New')).toBeVisible()
    expect(screen.getAllByText(text)).toHaveLength(1)
  })

  it('shows on the lot’s own record, and on no other', async () => {
    const { processing } = flagsClient(batch.id, [problemFlag(lotId)])

    const detail = (record: BatchRecordDto) => (
      <RecordDetail
        batch={batch}
        record={record}
        save={async () => true}
        disabled={false}
        reportFor={() => () => undefined}
      />
    )

    const view = render(detail(lot({})), { clients: { processing } })
    expect(await screen.findByRole('button', { name: 'Resolve' })).toBeVisible()
    view.rerender(detail(lot({ key: 'tag:smd', type: 'tag' })))
    expect(screen.queryByRole('region', { name: 'Flagged by agents' })).toBeNull()
  })
})
