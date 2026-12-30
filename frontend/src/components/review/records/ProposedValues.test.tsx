import { AGENT_LOT, EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { ReloadContext } from '#/context'
import { RecordDetail } from './RecordDetail'

const context = '0b6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03'

const id = (n: number) => `0b6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

const lotId = id(101)

const ref = (n: number, model: string, pk: string) => ({
  observation_id: id(n),
  target_context_id: context,
  model,
  pk,
})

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
  observations: [],
  notes: [],
  selections: [],
} as unknown as CaptureSnapshotDto

const spec = {
  name: 'HC-49 16 MHz crystal',
  category: ref(901, 'category', '81'),
  parameters: [
    {
      template: ref(903, 'parameter_template', '201'),
      category_mapping: ref(905, 'category_parameter', '301'),
      value: '16 MHz',
    },
  ],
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
  proposed_values: [
    {
      field: 'name',
      label: 'Name',
      value: 'HC-49 16 MHz crystal',
      step: 'research',
      proposal_id: id(710),
      state: 'proposed',
      confirm: null,
      blocked: 'Confirm all to start this Part from these values, then confirm each change.',
    },
    {
      field: 'parameter',
      template_pk: '201',
      label: 'Frequency',
      value: '16 MHz',
      step: 'research',
      proposal_id: id(710),
      source_kind: 'distributor_page',
      state: 'proposed',
      confirm: null,
      blocked: 'Confirm all to start this Part from these values, then confirm each change.',
    },
  ],
  confirm_all: { kind: 'start_part', label: 'HC-49 16 MHz crystal', spec, lot_ids: [lotId] },
} as unknown as BatchRecordDto

const reportFor = () => () => undefined

describe('ProposedValues', () => {
  it('shows each proposed value with its step and source, and confirms all as one edit', async () => {
    const save = vi.fn(async () => true)
    render(
      <RecordDetail
        batch={batch}
        record={proposedPart}
        save={save}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    const section = screen.getByRole('region', { name: 'Proposed values' })
    const frequency = within(section).getByRole('listitem', { name: 'Frequency: 16 MHz' })
    expect(within(frequency).getByText('Proposed')).toBeTruthy()
    expect(
      within(frequency).getByRole('button', { name: /Source: Research · distributor page/i }),
    ).toBeTruthy()
    // A Part with no spec starts from all its values at once.
    expect(within(frequency).getByText(/Confirm all to start this Part/)).toBeTruthy()
    await userEvent.click(within(section).getByRole('button', { name: 'Confirm all 2' }))
    expect(save).toHaveBeenCalledWith(proposedPart.confirm_all)
  })

  it('gives the agent’s reason, and says a value came from the manufacturer’s page', async () => {
    const user = userEvent.setup()
    const reasoned = structuredClone(proposedPart)
    const page = {
      count: 1,
      kinds: [{ kind: 'web_page', count: 1 }],
      entries: [{ kind: 'web_page', url: 'https://example.com/hc49', title: 'HC-49 crystals' }],
      conflict: false,
      conflicting: 0,
      others: [],
    }
    Object.assign(reasoned.proposed_values![1], {
      confidence: 'high',
      sources: page,
      source_kind: 'manufacturer_page',
      stated_reason: 'Printed under the logo.',
    })
    render(
      <RecordDetail
        batch={batch}
        record={reasoned}
        save={vi.fn(async () => true)}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    const frequency = screen.getByRole('listitem', { name: 'Frequency: 16 MHz' })
    expect(frequency).toHaveTextContent('From Research · Manufacturer page')
    await user.click(within(frequency).getByRole('button', { name: /^Frequency: High confidence/ }))
    expect(screen.getByText('Printed under the logo.')).toBeInTheDocument()
  })

  it('shows a value’s level and its sources counted by kind, with each listed in its details', async () => {
    const user = userEvent.setup()
    const counted = structuredClone(proposedPart)
    Object.assign(counted.proposed_values![1], {
      confidence: 'high',
      sources: {
        count: 2,
        kinds: [
          { kind: 'photo', count: 1 },
          { kind: 'web_page', count: 1 },
        ],
        entries: [
          { kind: 'web_page', url: 'https://example.com/hc49.pdf', title: 'HC-49 datasheet' },
          { kind: 'photo', evidence_id: id(801), version_id: id(802) },
        ],
        conflict: false,
        conflicting: 0,
        others: [],
      },
    })
    render(
      <RecordDetail
        batch={batch}
        record={counted}
        save={vi.fn()}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    const frequency = within(screen.getByRole('region', { name: 'Proposed values' })).getByRole(
      'listitem',
      { name: 'Frequency: 16 MHz' },
    )
    expect(within(frequency).getByText(/^From Research/)).toBeTruthy()
    await user.click(
      within(frequency).getByRole('button', {
        name: 'Frequency: High confidence, 2 sources. Show details.',
      }),
    )

    const details = await screen.findByRole('dialog', { name: 'Frequency: confidence and sources' })
    expect(details).not.toHaveTextContent('No sources.')
    expect(
      within(within(details).getByRole('list', { name: 'Sources' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Web pageHC-49 datasheet · agent-reported', 'PhotoOpen in Capture'])
  })

  it('shows the manufacturer proposed with an MPN, with its own level and the stages that disagree', async () => {
    const user = userEvent.setup()
    const withMaker = structuredClone(proposedPart)
    Object.assign(withMaker.proposed_values![1], {
      manufacturer: {
        value: 'Motorola',
        stated_reason: 'The page is under their name',
        step: 'research',
        confidence: 'medium',
        sources: {
          count: 1,
          kinds: [{ kind: 'web_page', count: 1 }],
          entries: [{ kind: 'web_page', url: 'https://example.com/mc.pdf', title: 'Datasheet' }],
          conflict: true,
          conflicting: 2,
          others: [
            {
              value: 'Texas Instruments',
              from: [{ step: 'examine', proposal_id: id(900), alternative: false, sources: [] }],
            },
          ],
        },
      },
    })
    render(
      <RecordDetail
        batch={batch}
        record={withMaker}
        save={vi.fn()}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    const maker = within(screen.getByRole('region', { name: 'Proposed values' })).getByLabelText(
      'Manufacturer: Motorola',
    )
    await user.click(
      within(maker).getByRole('button', {
        name: 'Manufacturer: Medium confidence, sources conflict, 2 different values. Show details.',
      }),
    )

    const details = await screen.findByRole('dialog', {
      name: 'Manufacturer: confidence and sources',
    })
    expect(details).toHaveTextContent('Motorola · shown, from Research')
    expect(details).toHaveTextContent('The page is under their name.')
    expect(details).toHaveTextContent('Texas Instruments · from Examine')
  })

  it('says in each source popover why the MPN and its manufacturer are unconfirmed', async () => {
    const user = userEvent.setup()
    const evidence = {
      count: 1,
      kinds: [{ kind: 'photo', count: 1 }],
      entries: [],
      conflict: false,
      conflicting: 0,
      others: [],
    }
    const record = {
      ...proposedPart,
      proposed_values: [
        {
          field: 'mpn',
          label: 'MPN',
          value: 'LTST-C191KRKT',
          step: 'examine',
          proposal_id: id(900),
          confidence: 'low',
          sources: evidence,
          used: 'provisional',
          reasons: ['low'],
          state: 'proposed',
          confirm: null,
          manufacturer: {
            value: 'Lite-On',
            step: 'examine',
            confidence: 'high',
            sources: evidence,
            used: 'provisional',
            waits_on: 'mpn',
          },
        },
      ],
    } as unknown as BatchRecordDto
    render(
      <RecordDetail
        batch={batch}
        record={record}
        save={vi.fn()}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    const list = within(screen.getByRole('region', { name: 'Proposed values' }))
    expect(list.getByText('Lite-On')).toHaveAttribute('data-used', 'provisional')
    await user.click(list.getByRole('button', { name: /^MPN: Low/ }))
    expect(await screen.findByRole('dialog', { name: /^MPN/ })).toHaveTextContent(
      'Unconfirmed because its confidence is Low.',
    )
    await user.keyboard('{Escape}')
    await user.click(list.getByRole('button', { name: /^Manufacturer: High/ }))
    expect(await screen.findByRole('dialog', { name: /^Manufacturer/ })).toHaveTextContent(
      'Unconfirmed because the MPN it is saved with is.',
    )
  })

  it('keeps the operator’s value and offers a differing proposal as a suggestion', async () => {
    const save = vi.fn(async () => true)
    const suggestion = {
      field: 'name',
      label: 'Name',
      value: 'Fast switching diode SOD-123',
      step: 'research',
      proposal_id: id(720),
      state: 'suggestion',
      confirm: {
        kind: 'record',
        target: { kind: 'part', part_subject_id: id(11) },
        operation: {
          op: 'set_name',
          value: 'Fast switching diode SOD-123',
          base: 'Switching diode',
        },
      },
    }
    const record = {
      ...proposedPart,
      key: `part:${id(11)}`,
      label: 'Switching diode',
      state: 'new',
      decision: null,
      fields: [{ name: 'name', value: 'Switching diode', origin: { kind: 'operator' } }],
      proposed_values: [
        suggestion,
        {
          field: 'mpn',
          label: 'MPN',
          value: '1N4148WS-7-F',
          step: 'research',
          proposal_id: id(720),
          state: 'suggestion',
          identity_correction: true,
          confirm: {
            kind: 'record',
            target: { kind: 'manufacturer_part', part_subject_id: id(11) },
            operation: { op: 'set_mpn', company: ref(909, 'company', '61'), mpn: '1N4148WS-7-F' },
          },
        },
      ],
      confirm_all: undefined,
    } as unknown as BatchRecordDto
    const withPart = {
      ...batch,
      parts: [
        {
          id: id(11),
          label: 'Diode',
          revision: '1',
          choice: { mode: 'create', spec: { ...spec, name: 'Switching diode', parameters: [] } },
        },
      ],
      observations: [
        {
          id: id(901),
          model: 'category',
          pk: '81',
          mapping: { kind: 'category' },
          target_context_id: context,
          label: 'Crystals',
          observed_at: '2026-11-30T00:00:00.000Z',
        },
      ],
    } as unknown as CaptureSnapshotDto
    render(
      <RecordDetail
        batch={withPart}
        record={record}
        save={save}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    // The saved value stays the operator's.
    expect(screen.getByRole('table', { name: /saved values/ }).textContent).toContain(
      'Switching diode',
    )
    const name = screen.getByRole('listitem', { name: 'Name: Fast switching diode SOD-123' })
    expect(within(name).getByText('Suggestion')).toBeTruthy()
    expect(within(name).getByText(/Your value stays/)).toBeTruthy()
    // No Confirm all: every proposal differs from a value the operator set.
    expect(screen.queryByRole('button', { name: /Confirm all/ })).toBeNull()
    const mpn = screen.getByRole('listitem', { name: 'MPN: 1N4148WS-7-F' })
    expect(within(mpn).getByText(/searches InvenTree again/)).toBeTruthy()
    await userEvent.click(within(name).getByRole('button', { name: 'Use this name' }))
    expect(save).toHaveBeenCalledWith(suggestion.confirm)
  })

  it('offers each suggested tag by itself or all at once, and waits for a saved one to be read', async () => {
    const user = userEvent.setup()
    const save = vi.fn(async () => true)

    const tag = (value: string, tag_check: string) => ({
      field: 'tag',
      label: 'Tag',
      value,
      step: 'research',
      proposal_id: id(720),
      state: 'suggestion',
      tag_check,
      confirm: {
        kind: 'record',
        target: { kind: 'part', part_subject_id: id(11) },
        operation: { op: 'set_tags', tags: ['Bench', value], base: ['Bench'] },
      },
    })

    const tags = [tag('SMD', 'name_exists'), tag('Timing', 'checked')]
    const record = {
      ...proposedPart,
      key: `part:${id(11)}`,
      state: 'new',
      decision: null,
      proposed_values: tags,
      confirm_all: undefined,
    } as unknown as BatchRecordDto

    const holding = (held: string[]) =>
      ({
        ...batch,
        parts: [
          {
            id: id(11),
            label: 'Crystal',
            revision: '1',
            choice: { mode: 'create', spec: { ...spec, tags: held } },
          },
        ],
      }) as unknown as CaptureSnapshotDto

    const detail = (held: string[]) => (
      <RecordDetail
        batch={holding(held)}
        record={record}
        save={save}
        disabled={false}
        reportFor={reportFor}
      />
    )

    const { rerender } = render(detail(['Bench']))

    const smd = screen.getByRole('listitem', { name: 'Tag: SMD' })
    expect(smd).toHaveTextContent('InvenTree already has this tag.')
    expect(smd).not.toHaveTextContent('Your value stays')
    expect(screen.getByRole('listitem', { name: 'Tag: Timing' })).toHaveTextContent('New tag')
    await user.click(within(smd).getByRole('button', { name: 'Add this tag' }))
    expect(save).toHaveBeenLastCalledWith(tags[0].confirm)

    await user.click(screen.getByRole('button', { name: 'Add all 2 tags' }))
    expect(save).toHaveBeenLastCalledWith({
      ...tags[0].confirm,
      operation: { op: 'set_tags', tags: ['Bench', 'SMD', 'Timing'], base: ['Bench'] },
    })

    // The batch has the saved tag before its records are read again.
    rerender(detail(['Bench', 'SMD']))
    expect(screen.getByRole('button', { name: 'Add all 2 tags' })).toBeDisabled()
    for (const button of screen.getAllByRole('button', { name: 'Add this tag' })) {
      expect(button).toBeDisabled()
    }
  })

  it('keeps a proposal after a revision conflict and offers to load current values', async () => {
    const save = vi.fn(async () => false)
    const reload = vi.fn(async () => true)
    render(
      <ReloadContext.Provider value={reload}>
        <RecordDetail
          batch={batch}
          record={proposedPart}
          save={save}
          disabled={false}
          reportFor={reportFor}
        />
      </ReloadContext.Provider>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Confirm all 2' }))
    expect(save).toHaveBeenCalledTimes(1)
    // Nothing was saved, so the proposals stay as they were and current values can be loaded.
    expect(screen.getByRole('listitem', { name: 'Frequency: 16 MHz' })).toBeTruthy()
    await userEvent.click(
      screen.getByRole('button', { name: 'Load current values, keep this draft' }),
    )
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('shows an existing-Part target’s decision and what one approval can add', () => {
    const record = {
      key: `part:${id(12)}`,
      type: 'part',
      label: 'RES-0144',
      state: 'exists',
      target: null,
      fields: [],
      part_ids: [id(12)],
      lot_ids: [lotId],
      decision: null,
      mapped: { model: 'part', pk: '144' },
      match_target: { decision: 'add_stock', part_pk: '144', name: 'RES-0144', lot_ids: [lotId] },
      fills: [
        {
          kind: 'part_image',
          label: 'Part image',
          state: 'ready',
          detail: 'One approval sets the confirmed image on RES-0144.',
        },
      ],
      unsupported: [
        {
          field: 'description',
          value: 'A new description',
          why: 'Changing fields of an existing Part is not supported yet.',
          reason: null,
          nearest: 'Edit RES-0144 in InvenTree.',
        },
      ],
    } as unknown as BatchRecordDto
    render(
      <RecordDetail
        batch={batch}
        record={record}
        save={vi.fn()}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    expect(screen.getByText('Add stock to RES-0144, as decided in Match.')).toBeTruthy()
    const fills = screen.getByRole('region', { name: 'Match decision' })
    expect(within(fills).getByText('One approval applies it')).toBeTruthy()
    const unsupported = screen.getByRole('region', { name: 'Not supported yet' })
    expect(within(unsupported).getByText('Instead: Edit RES-0144 in InvenTree.')).toBeTruthy()
  })

  it('a confirmed fill this deployment can’t apply says so instead of one approval applying it', () => {
    const record = {
      key: `part:${id(12)}`,
      type: 'part',
      label: 'RES-0144',
      state: 'exists',
      target: null,
      fields: [],
      part_ids: [id(12)],
      lot_ids: [lotId],
      decision: null,
      match_target: { decision: 'add_stock', part_pk: '144', name: 'RES-0144', lot_ids: [lotId] },
      fills: [
        {
          kind: 'part_image',
          label: 'Part image',
          state: 'confirmed_unavailable',
          detail:
            'Confirmed; this deployment can’t apply it yet: it needs the third effects version.',
        },
      ],
    } as unknown as BatchRecordDto
    render(
      <RecordDetail
        batch={batch}
        record={record}
        save={vi.fn()}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    const fills = screen.getByRole('region', { name: 'Match decision' })
    expect(within(fills).getByText('Confirmed; not applicable here yet')).toBeTruthy()
    expect(within(fills).queryByText('One approval applies it')).toBeNull()
  })

  it('names each lot’s key parameter fill when several lots fill one Part', () => {
    const second = id(102)
    const twoLots = {
      ...batch,
      lots: [...batch.lots, { ...batch.lots[0], id: second, label: 'MCU tray' }],
    } as unknown as CaptureSnapshotDto

    const fill = (lot: string) => ({
      kind: 'parameter',
      label: 'Flash',
      state: 'needs_confirmation',
      detail: 'Enter the value to fill, or leave it empty.',
      lot_id: lot,
      part_pk: '12',
      template_pk: '201',
    })

    const record = {
      key: `part:${id(12)}`,
      type: 'part',
      label: 'MCU-0012',
      state: 'exists',
      target: null,
      fields: [],
      part_ids: [id(12)],
      lot_ids: [lotId, second],
      decision: null,
      match_target: {
        decision: 'fill_gaps',
        part_pk: '12',
        name: 'MCU-0012',
        lot_ids: [lotId, second],
      },
      fills: [fill(lotId), fill(second)],
    } as unknown as BatchRecordDto
    render(
      <RecordDetail
        batch={twoLots}
        record={record}
        save={vi.fn()}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    const fills = screen.getByRole('region', { name: 'Match decision' })
    expect(within(fills).getByText('Flash · Crystal tray')).toBeTruthy()
    expect(within(fills).getByText('Flash · MCU tray')).toBeTruthy()
  })
})

describe('LocationProposal', () => {
  const location = {
    key: 'location:proposed:44',
    type: 'location',
    label: 'Drawer 4',
    state: 'choose',
    target: null,
    fields: [],
    part_ids: [],
    lot_ids: [lotId],
    decision: null,
    mapped: { model: 'location', pk: '44' },
    location_proposal: {
      pk: '44',
      target_context_id: context,
      reasons: [{ lot_id: lotId, reason: 'from RES-0144’s existing stock', part_pk: '144' }],
      observation_id: null,
    },
  } as unknown as BatchRecordDto

  it('offers no message to an agent, and reads the location before setting it', async () => {
    const save = vi.fn(async () => true)
    const observed = {
      id: id(950),
      model: 'location' as const,
      pk: '44',
      target_context_id: context,
      label: 'Drawer 4',
      observed_at: '2026-11-30T00:00:00.000Z',
    }
    const observe = vi.fn(async () => observed)
    const ask = vi.fn(() => vi.fn(async () => undefined))
    render(
      <RecordDetail
        batch={batch}
        record={location}
        records={[location]}
        save={save}
        disabled={false}
        reportFor={reportFor}
        ask={ask}
      />,
      { commands: { observe } },
    )
    expect(screen.queryByRole('textbox', { name: /^Message |^Ask / })).toBeNull()
    expect(screen.getByText(/proposed from RES-0144’s existing stock/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Confirm for Crystal tray' }))
    expect(observe).toHaveBeenCalledWith('location', '44', context)
    expect(save).toHaveBeenCalledWith({
      kind: 'confirm_location',
      lot_id: lotId,
      part_pk: '144',
      location: {
        observation_id: id(950),
        target_context_id: context,
        model: 'location',
        pk: '44',
      },
    })
  })

  it('sets nothing when the location can’t be read in the current target', async () => {
    const save = vi.fn(async () => true)
    render(
      <RecordDetail
        batch={batch}
        record={location}
        records={[location]}
        save={save}
        disabled={false}
        reportFor={reportFor}
      />,
      { commands: { observe: async () => null } },
    )
    await userEvent.click(screen.getByRole('button', { name: 'Confirm for Crystal tray' }))
    expect(save).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(
      /couldn’t be read in the current InvenTree target/,
    )
  })
})
