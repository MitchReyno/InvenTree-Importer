import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { BatchRecordDto, CapturePartSpecDto, CaptureSnapshotDto } from '@invimport/contracts'
import { describe, expect, it, vi } from 'vitest'
import { recordAsk } from '#/test/record-ask'
import { render } from '#/test/render'
import { ParameterMatrix } from './ParameterMatrix'

const ref = (id: string, pk: string, model: string) => ({
  observation_id: id,
  target_context_id: 't',
  model,
  pk,
})

const batch = {
  ...EMPTY_CAPTURE,
  lots: [],
  notes: [],
  observations: [
    { id: 'cap', label: 'Capacitors' },
    {
      id: 'volt',
      label: 'Voltage',
      model: 'parameter_template',
      pk: '5',
      target_context_id: 't',
      mapping: { kind: 'parameter_template', model_type: 'part.part', enabled: true },
    },
    {
      id: 'cm',
      label: 'Capacitors · Voltage',
      model: 'category_parameter',
      pk: '6',
      target_context_id: 't',
      mapping: { kind: 'category_parameter', category_id: '90', template_id: '5' },
    },
  ],
  parts: [
    {
      id: 'c',
      label: 'CAP-0101',
      choice: {
        mode: 'create',
        spec: {
          name: 'CAP-0101',
          category: ref('cap', '90', 'category'),
          parameters: [
            {
              template: ref('volt', '5', 'parameter_template'),
              category_mapping: ref('cm', '6', 'category_parameter'),
              value: '25 V',
            },
          ],
          manufacturer: null,
          supplier: null,
          tags: [],
        },
      },
    },
  ],
} as unknown as CaptureSnapshotDto

const records = [
  {
    key: 'parameter:c:5',
    type: 'parameter',
    label: 'Voltage: 25 V',
    state: 'new',
    target: { kind: 'parameter', part_subject_id: 'c', template_pk: '5' },
    part_ids: ['c'],
    lot_ids: [],
    decision: null,
    fields: [
      {
        name: 'value',
        value: '25 V',
        origin: {
          kind: 'step',
          step: 'research',
          proposal_id: 'p',
          source_kind: 'label',
          confidence: 'medium',
          alternatives: [{ value: '35 V', source_kind: 'datasheet' }],
          chosen_because: 'Using the label.',
        },
      },
    ],
  },
  {
    key: 'part:c',
    type: 'part',
    label: 'CAP-0101',
    state: 'new',
    target: { kind: 'part', part_subject_id: 'c' },
    part_ids: ['c'],
    lot_ids: [],
    decision: null,
    fields: [],
    required_missing: [{ template_pk: '7', name: 'Dielectric', reason: 'Not in the pages read.' }],
  },
] as unknown as BatchRecordDto[]

describe('ParameterMatrix', () => {
  it('shows each agent value’s level and sources as a compact chip', async () => {
    const part = batch.parts[0]
    const parts = ['c', 'd', 'e'].map((partId, index) => ({
      ...part,
      id: partId,
      label: `CAP-010${index + 1}`,
      choice: {
        ...part.choice,
        spec: {
          ...(part.choice as { spec: CapturePartSpecDto }).spec,
          parameters: [
            {
              ...(part.choice as { spec: CapturePartSpecDto }).spec.parameters[0],
              value: `${index + 2}5 V`,
            },
          ],
        },
      },
    }))

    const summary = (count: number, conflicting: number) => ({
      count,
      kinds: count > 0 ? [{ kind: 'note', count }] : [],
      entries: Array.from({ length: count }, (_, index) => ({
        kind: 'note',
        note_id: `n${index}`,
      })),
      conflict: conflicting > 0,
      conflicting,
      others:
        conflicting > 0
          ? [
              {
                value: '50 V',
                from: [{ step: 'examine', proposal_id: 'q', alternative: false, sources: [] }],
              },
            ]
          : [],
    })

    const said = [
      ['high', summary(2, 0)],
      ['medium', summary(0, 0)],
      ['medium', summary(1, 2)],
    ] as const
    const valued = parts.map((item, index) => ({
      key: `parameter:${item.id}:5`,
      type: 'parameter',
      label: `Voltage: ${index + 2}5 V`,
      state: 'new',
      target: { kind: 'parameter', part_subject_id: item.id, template_pk: '5' },
      part_ids: [item.id],
      lot_ids: [],
      decision: null,
      fields: [
        {
          name: 'value',
          value: `${index + 2}5 V`,
          origin: {
            kind: 'step',
            step: 'research',
            proposal_id: 'p',
            confidence: said[index][0],
            sources: said[index][1],
            ...(index === 1
              ? {
                  used: 'provisional',
                  reasons: ['medium', 'no_sources'],
                  chosen_because: 'The lid gives it',
                }
              : {}),
          },
        },
      ],
    })) as unknown as BatchRecordDto[]
    // An unconfirmed value is on its record only, never in the Part's own spec.
    const unconfirmed = parts[1].choice
    parts[1] = {
      ...parts[1],
      choice: { ...unconfirmed, spec: { ...unconfirmed.spec, parameters: [] } },
    }
    render(
      <ParameterMatrix
        batch={{ ...batch, parts } as unknown as CaptureSnapshotDto}
        records={valued}
        open={vi.fn()}
        edit={vi.fn(async () => true)}
      />,
    )

    const chips = ['CAP-0101', 'CAP-0102', 'CAP-0103'].map((label) =>
      screen.getByRole('button', { name: new RegExp(`^${label}, Voltage: \\w+ confidence`) }),
    )
    expect(chips.map((chip) => [chip.textContent, chip.getAttribute('title')])).toEqual([
      ['High2', 'High confidence · 2 sources'],
      ['Medium!0', 'Medium confidence · No sources'],
      ['Medium×2', 'Medium confidence · 2 values conflict'],
    ])
    // An unconfirmed value is marked in its cell, and says in words that nothing imports it yet.
    const cell = screen.getByRole('button', { name: 'CAP-0102, Voltage: 35 V, unconfirmed' })
    expect(within(cell).getByText('35 V')).toHaveAttribute('data-used', 'provisional')
    await userEvent.click(chips[1])
    expect(
      screen.getByText(/^The lid gives it\. Unconfirmed .*Not imported unless confirmed\.$/),
    ).toBeVisible()
  })

  it('marks a disputed value and a template the category needs, and resolves the dispute', async () => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => true)
    render(
      <ParameterMatrix
        batch={batch}
        records={records}
        open={vi.fn()}
        edit={edit}
        ask={(record, step) =>
          record.key === 'parameter:c:5' && step === 'research' ? recordAsk() : undefined
        }
      />,
    )
    const matrix = screen.getByRole('region', { name: 'Parameters by category' })
    expect(within(matrix).getByRole('columnheader', { name: /Dielectric/ })).toHaveTextContent(
      'Required here',
    )
    const missing = within(matrix).getByRole('cell', { name: /missing/ })
    expect(missing).toHaveTextContent('! missing')
    expect(missing).toHaveAccessibleDescription('Not in the pages read.')
    expect(
      within(matrix).getByRole('button', { name: /CAP-0101, Voltage: 25 V/ }),
    ).toHaveTextContent('◆')

    const conflict = within(matrix).getByRole('group', {
      name: 'CAP-0101 Voltage: sources disagree',
    })
    expect(conflict).toHaveTextContent(
      'CAP-0101 Voltage: the label says 25 V; the datasheet says 35 V. Using the label.',
    )
    await user.click(within(conflict).getByRole('button', { name: 'Use 35 V' }))
    expect(edit).toHaveBeenCalledWith({
      kind: 'record',
      target: { kind: 'parameter', part_subject_id: 'c', template_pk: '5' },
      operation: {
        op: 'set_parameter',
        template: ref('volt', '5', 'parameter_template'),
        category_mapping: ref('cm', '6', 'category_parameter'),
        value: '35 V',
        // The parameter as this page read it, so a value saved since is refused.
        base: {
          template: ref('volt', '5', 'parameter_template'),
          category_mapping: ref('cm', '6', 'category_parameter'),
          value: '25 V',
        },
      },
    })
    expect(within(conflict).getByRole('button', { name: 'Ask Research' })).toBeVisible()
  })

  it('offers Ask again once the sources disagree about something else', async () => {
    const user = userEvent.setup()

    const matrix = (shown: typeof records) => (
      <ParameterMatrix
        batch={batch}
        records={shown}
        open={vi.fn()}
        ask={(record) => (record.key === 'parameter:c:5' ? recordAsk() : undefined)}
      />
    )

    const view = render(matrix(records))

    const conflict = () =>
      within(screen.getByRole('group', { name: 'CAP-0101 Voltage: sources disagree' }))

    await user.click(conflict().getByRole('button', { name: 'Ask Research' }))
    await user.click(conflict().getByRole('button', { name: 'Send to Research' }))
    await conflict().findByText('Asked Research')
    view.rerender(
      matrix(
        JSON.parse(
          JSON.stringify(records).replace(
            '"value":"35 V","source_kind":"datasheet"',
            '"value":"50 V","source_kind":"datasheet"',
          ),
        ),
      ),
    )
    expect(conflict().queryByText('Asked Research')).toBeNull()
    expect(conflict().getByRole('button', { name: 'Ask Research' })).toBeVisible()
  })

  it('saves nothing while records cannot be edited, and guards an unsent question', async () => {
    const user = userEvent.setup()
    const reports = new Map<string, boolean>()

    const reportFor = (source: string) => (dirty: boolean) => reports.set(source, dirty)

    render(
      <ParameterMatrix
        batch={batch}
        records={records}
        open={vi.fn()}
        edit={vi.fn(async () => true)}
        ask={(record) => (record.key === 'parameter:c:5' ? recordAsk() : undefined)}
        disabled
        reportFor={reportFor}
      />,
    )
    const conflict = screen.getByRole('group', { name: 'CAP-0101 Voltage: sources disagree' })
    expect(within(conflict).getByRole('button', { name: 'Use 35 V' })).toBeDisabled()
    await user.click(within(conflict).getByRole('button', { name: 'Ask Research' }))
    expect(reports.get('matrix:parameter:c:5:conflict')).toBe(true)
  })

  it('offers no Ask where the step has no open session', () => {
    render(<ParameterMatrix batch={batch} records={records} open={vi.fn()} edit={vi.fn()} />)
    expect(screen.queryByRole('button', { name: /^Ask/ })).toBeNull()
  })

  it('sends the parameter it read as the base when its link is a draft', async () => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => true)
    const link = { draft_id: '0b6f9a52-4e1d-4c1a-9f65-000000000052', kind: 'category_parameter' }
    const read = {
      template: ref('volt', '5', 'parameter_template'),
      category_mapping: link,
      value: '25 V',
    }
    const drafted = {
      ...batch,
      catalogue_drafts: [
        {
          draft_id: link.draft_id,
          kind: 'category_parameter',
          value: { category: ref('cap', '90', 'category'), template: read.template },
          version: '4',
          actor_id: link.draft_id,
          created_at: '2026-12-11T00:00:00.000Z',
        },
      ],
      parts: [
        {
          ...batch.parts[0],
          choice: {
            mode: 'create',
            spec: {
              ...(batch.parts[0].choice as { spec: object }).spec,
              parameters: [read],
            },
          },
        },
      ],
    } as unknown as CaptureSnapshotDto
    render(<ParameterMatrix batch={drafted} records={records} open={vi.fn()} edit={edit} />)
    const conflict = screen.getByRole('group', { name: 'CAP-0101 Voltage: sources disagree' })
    await user.click(within(conflict).getByRole('button', { name: 'Use 35 V' }))
    expect(edit).toHaveBeenCalledWith({
      kind: 'record',
      target: { kind: 'parameter', part_subject_id: 'c', template_pk: '5' },
      operation: {
        op: 'set_parameter',
        template: ref('volt', '5', 'parameter_template'),
        category_mapping: link,
        value: '35 V',
        base: read,
      },
    })
  })
})
