import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import { drawLive } from '#/test/live-batch'
import { render } from '#/test/render'
import { listedOptions, pickOption, picker } from '#/test/picker'
import { RecordDetail } from './RecordDetail'

const id = (n: number) => `0b6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

const context = id(3)
const partId = id(10)

const observation = (n: number, label: string, model: string, pk: string, mapping: object) => ({
  id: id(n),
  label,
  model,
  pk,
  target_context_id: context,
  mapping,
})

const ref = (n: number, model: string, pk: string) => ({
  observation_id: id(n),
  target_context_id: context,
  model,
  pk,
})

const draftRef = (n: number, kind: string) => ({ draft_id: id(n), kind })

const draft = (n: number, kind: string, value: object) => ({
  draft_id: id(n),
  kind,
  value,
  version: '4',
  actor_id: id(2),
  created_at: '2026-12-11T00:00:00.000Z',
})

const resistors = ref(901, 'category', '81')
const resistance = ref(903, 'parameter_template', '201')

const spec = {
  name: 'Thin film resistor',
  category: resistors,
  parameters: [
    { template: resistance, category_mapping: ref(905, 'category_parameter', '301'), value: '10k' },
  ],
  manufacturer: { company: ref(909, 'company', '12'), mpn: 'R-9' },
  supplier: null,
  tags: [],
}

/** A batch holding a category draft under Resistors, a template draft and links for each. */
function batchWith(extra: object = {}) {
  return {
    ...EMPTY_CAPTURE,
    id: id(1),
    revision: '4',
    archived: false,
    target_context_id: context,
    defaults: { location: { mode: 'unset' } },
    lots: [],
    observations: [
      observation(901, 'Resistors', 'category', '81', { kind: 'category' }),
      observation(902, 'Capacitors', 'category', '82', { kind: 'category' }),
      observation(903, 'Resistance', 'parameter_template', '201', {
        kind: 'parameter_template',
        model_type: 'part.part',
        enabled: true,
      }),
      observation(905, 'Resistors · Resistance', 'category_parameter', '301', {
        kind: 'category_parameter',
        category_id: '81',
        template_id: '201',
      }),
      observation(909, 'Yageo', 'company', '12', {
        kind: 'company',
        manufacturer: true,
        supplier: false,
      }),
    ],
    parts: [{ id: partId, label: 'Reel', revision: '1', choice: { mode: 'create', spec } }],
    catalogue_drafts: [
      draft(50, 'category', { name: 'Thin film', parent: resistors }),
      draft(51, 'parameter_template', {
        name: 'Tolerance',
        units: '%',
        choices: [],
        checkbox: false,
      }),
      draft(52, 'category_parameter', { category: draftRef(50, 'category'), template: resistance }),
      draft(54, 'category_parameter', {
        category: resistors,
        template: draftRef(51, 'parameter_template'),
      }),
    ],
    ...extra,
  } as unknown as CaptureSnapshotDto
}

const partRecord = (offers: object[] = []) =>
  ({
    key: `part:${partId}`,
    type: 'part',
    label: 'Reel',
    state: 'new',
    target: { kind: 'part', part_subject_id: partId },
    fields: [],
    part_ids: [partId],
    lot_ids: [],
    decision: null,
    ...(offers.length ? { draft_offers: offers } : {}),
  }) as unknown as BatchRecordDto

function show(batch: CaptureSnapshotDto, record: BatchRecordDto) {
  const save = vi.fn<(change: unknown) => Promise<boolean>>(async () => true)
  render(
    <RecordDetail
      batch={batch}
      record={record}
      save={save}
      disabled={false}
      reportFor={() => vi.fn()}
    />,
  )
  return save
}

describe('taking a proposal the batch already drafts', () => {
  it('uses the batch’s category draft and its links rather than drafting twins', async () => {
    const user = userEvent.setup()
    const save = show(
      batchWith(),
      partRecord([{ field: 'category', name: 'Thin film', reason: 'The reel says thin film.' }]),
    )
    const offers = screen.getByRole('region', { name: 'Create as a draft' })
    // The offer starts under the Part's category, where the batch already drafts Thin film.
    await user.click(
      within(offers).getByRole('button', {
        name: 'Use Thin film (new) and move this Part into it',
      }),
    )
    expect(save).toHaveBeenLastCalledWith({
      kind: 'record',
      target: { kind: 'part', part_subject_id: partId },
      operation: {
        op: 'set_category',
        reference: draftRef(50, 'category'),
        parameter_mappings: [
          { template_pk: '201', category_mapping: draftRef(52, 'category_parameter') },
        ],
        drop_parameters: [],
        base: resistors,
      },
    })
  })

  it('drafts a category under the parent chosen, and says where it goes', async () => {
    const user = userEvent.setup()
    const save = show(batchWith(), partRecord([{ field: 'category', name: 'Film', reason: null }]))
    const offers = screen.getByRole('region', { name: 'Create as a draft' })
    expect(
      within(offers).getByRole('button', {
        name: 'Create Film as a new category under Resistors and move this Part into it',
      }),
    ).toBeVisible()
    await pickOption(user, 'Parent of Film', 'Top level', offers)
    await user.click(
      within(offers).getByRole('button', {
        name: 'Create Film as a new category under the top level and move this Part into it',
      }),
    )
    const change = save.mock.lastCall![0] as { drafts: { kind: string; value: object }[] }
    expect(change.drafts.map((item) => [item.kind, item.value])).toEqual([
      ['category', { name: 'Film', parent: null }],
      ['category_parameter', { category: expect.any(Object), template: resistance }],
    ])
  })

  it.each([
    ['unchecked', /Not checked against InvenTree/],
    ['name_exists', /InvenTree already has a category with this name/],
    ['checked', null],
  ] as const)('says what a new category’s check found: %s', (check, says) => {
    const offer = { field: 'category', name: 'Film', reason: null, category_check: check }
    show(batchWith(), partRecord([offer]))
    const offers = screen.getByRole('region', { name: 'Create as a draft' })
    expect(within(offers).queryByText(says ?? /Not checked|already has/)).toEqual(
      says ? expect.anything() : null,
    )
    expect(within(offers).getByRole('button', { name: /^Create Film/ })).toBeEnabled()
  })

  it('drafts a category under a parent-only one, which a Part can’t go in', async () => {
    const user = userEvent.setup()
    const base = batchWith()
    const batch = {
      ...base,
      observations: base.observations.map((item) =>
        item.pk === '82' ? { ...item, structural: true } : item,
      ),
    }
    show(batch, partRecord([{ field: 'category', name: 'Film', reason: null }]))
    await pickOption(user, 'Parent of Film', 'Capacitors')
    expect(
      screen.getByRole('button', { name: /Create Film as a new category under Capacitors/ }),
    ).toBeEnabled()
    await user.click(picker('Move to category'))
    expect(screen.getByRole('option', { name: /^Capacitors/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
  })

  it('offers both readings of one template apart', () => {
    const errors = vi.spyOn(console, 'error')
    const reading = { field: 'parameter', name: 'Resistance', reason: null, template: resistance }
    show(
      batchWith(),
      partRecord([
        { ...reading, value: '1%' },
        { ...reading, value: '5%' },
      ]),
    )
    for (const value of ['1%', '5%']) {
      expect(
        screen.getByRole('button', {
          name: `Link Resistance to this Part’s category and set it to ${value}`,
        }),
      ).toBeVisible()
    }
    // React reports two children with one key here.
    expect(errors).not.toHaveBeenCalled()
    errors.mockRestore()
  })

  it('uses a template drafted under another case, adding only the value', async () => {
    const user = userEvent.setup()
    const save = show(
      batchWith(),
      partRecord([{ field: 'parameter', name: 'TOLERANCE', reason: null, value: '1%' }]),
    )
    await user.click(screen.getByRole('button', { name: 'Use Tolerance (new) and set it to 1%' }))
    expect(save).toHaveBeenLastCalledWith({
      kind: 'record',
      target: { kind: 'parameter', part_subject_id: partId, template_draft_id: id(51) },
      operation: {
        op: 'set_parameter',
        template: draftRef(51, 'parameter_template'),
        category_mapping: draftRef(54, 'category_parameter'),
        value: '1%',
        base: null,
      },
    })
  })
})

describe('choosing drafts on a Part', () => {
  it('lists draft categories, and maps each parameter through a link drafted there', async () => {
    const user = userEvent.setup()
    const save = show(batchWith(), partRecord())
    await user.click(picker('Move to category'))
    expect(listedOptions()).toEqual(['Keep Resistors', 'Capacitors', 'Thin film (new)'])
    await user.click(screen.getByRole('option', { name: 'Thin film (new)' }))
    await pickOption(user, 'Resistance in Thin film (new)', 'Resistance in Thin film (new link)')
    await user.click(screen.getByRole('button', { name: 'Save category' }))
    expect(save).toHaveBeenLastCalledWith({
      kind: 'record',
      target: { kind: 'part', part_subject_id: partId },
      operation: {
        op: 'set_category',
        reference: draftRef(50, 'category'),
        parameter_mappings: [
          { template_pk: '201', category_mapping: draftRef(52, 'category_parameter') },
        ],
        drop_parameters: [],
        base: resistors,
        base_dropped: [],
      },
    })
  })

  it('adds a draft template through its link, saying the parameter was absent', async () => {
    const user = userEvent.setup()
    const { changes, lose } = drawLive(
      (batch, save) => (
        <RecordDetail
          batch={batch}
          record={partRecord()}
          save={save}
          disabled={false}
          reportFor={() => vi.fn()}
        />
      ),
      batchWith(),
    )
    // Only what is sent matters here.
    lose('lost unsaved')
    await user.click(picker('Add a parameter'))
    // The template the Part already has isn't offered again.
    expect(listedOptions()).toEqual(['Not chosen', 'Tolerance (new)'])
    await user.click(screen.getByRole('option', { name: 'Tolerance (new)' }))
    await pickOption(user, 'Mapping in this category', 'Tolerance in Resistors (new link)')
    await user.type(screen.getByLabelText('Value'), ' 1% ')
    await user.click(screen.getByRole('button', { name: 'Add parameter' }))
    expect(changes()).toEqual([
      {
        kind: 'record',
        target: { kind: 'parameter', part_subject_id: partId, template_draft_id: id(51) },
        operation: {
          op: 'set_parameter',
          template: draftRef(51, 'parameter_template'),
          category_mapping: draftRef(54, 'category_parameter'),
          value: '1%',
          base: null,
        },
      },
    ])
  })

  it('removes a parameter on a draft with the parameter it removes as the base', async () => {
    const user = userEvent.setup()
    const drafted = {
      template: draftRef(51, 'parameter_template'),
      category_mapping: draftRef(54, 'category_parameter'),
      value: '1%',
    }
    const batch = batchWith({
      parts: [
        {
          id: partId,
          label: 'Reel',
          revision: '1',
          choice: { mode: 'create', spec: { ...spec, parameters: [drafted] } },
        },
      ],
    })
    const save = show(batch, {
      ...partRecord(),
      key: `parameter:${partId}:draft:${id(51)}`,
      type: 'parameter',
      label: 'Tolerance: 1%',
      target: { kind: 'parameter', part_subject_id: partId, template_draft_id: id(51) },
    } as unknown as BatchRecordDto)
    await user.click(screen.getByRole('button', { name: /^Remove Tolerance/ }))
    expect(save).toHaveBeenLastCalledWith({
      kind: 'record',
      target: { kind: 'parameter', part_subject_id: partId, template_draft_id: id(51) },
      operation: { op: 'remove_parameter', base: drafted },
    })
  })
})

describe('a proposed manufacturer the batch already drafts or holds as a supplier', () => {
  const proposed = {
    key: `company:proposed:manufacturer:${partId}`,
    type: 'company',
    label: 'GCT',
    state: 'choose',
    target: null,
    fields: [],
    part_ids: [partId],
    lot_ids: [],
    decision: { code: 'company_proposed_new', detail: 'Decision detail from the records read.' },
    proposed: {
      role: 'manufacturer',
      name: 'GCT',
      reason: 'The reel label reads GCT',
      number: 'R-10',
      likely: null,
      can_create: true,
    },
  } as unknown as BatchRecordDto

  /** A Part with a maker has none proposed (contracts/src/records-projection.ts). */
  const unmade = (patch?: Parameters<typeof batchWith>[0]) => {
    const batch = batchWith(patch)
    return {
      ...batch,
      parts: batch.parts.map((part) => ({
        ...part,
        choice: { mode: 'create', spec: { ...spec, manufacturer: null } },
      })),
    } as CaptureSnapshotDto
  }

  it('uses the manufacturer draft the batch has', async () => {
    const user = userEvent.setup()
    const batch = unmade()
    const save = show(
      {
        ...batch,
        catalogue_drafts: [...batch.catalogue_drafts, draft(53, 'manufacturer', { name: 'GCT' })],
      } as CaptureSnapshotDto,
      proposed,
    )
    await user.click(screen.getByRole('button', { name: 'Use GCT (new) as the manufacturer' }))
    expect(save).toHaveBeenLastCalledWith({
      kind: 'record',
      target: { kind: 'manufacturer_part', part_subject_id: partId },
      operation: {
        op: 'set_mpn',
        company: draftRef(53, 'manufacturer'),
        mpn: 'R-10',
        base: null,
      },
    })
  })

  it('offers no create when a supplier draft has the name, and says why', () => {
    show(
      unmade({
        reference_drafts: [{ draft_id: id(70), kind: 'company', value: { name: 'GCT' } }],
      }),
      proposed,
    )
    expect(screen.queryByRole('button', { name: /GCT.*as .*manufacturer/ })).toBeNull()
    expect(screen.getByText(/GCT is already a new supplier in this batch/)).toBeVisible()
  })
})

describe('mapping a template across Parts', () => {
  it('leaves out a Part in a draft category, which has no mapping to take', async () => {
    const user = userEvent.setup()
    const otherPart = id(11)
    const base = batchWith()
    const batch = {
      ...base,
      observations: [
        ...base.observations,
        observation(904, 'Ohms', 'parameter_template', '202', {
          kind: 'parameter_template',
          model_type: 'part.part',
          enabled: true,
        }),
        observation(906, 'Resistors · Ohms', 'category_parameter', '302', {
          kind: 'category_parameter',
          category_id: '81',
          template_id: '202',
        }),
      ],
      parts: [
        ...base.parts,
        {
          id: otherPart,
          label: 'Strip',
          revision: '1',
          choice: {
            mode: 'create',
            spec: {
              ...spec,
              name: 'Strip',
              category: draftRef(50, 'category'),
              parameters: [
                {
                  template: resistance,
                  category_mapping: draftRef(52, 'category_parameter'),
                  value: '1k',
                },
              ],
            },
          },
        },
      ],
    } as unknown as CaptureSnapshotDto
    const save = show(batch, {
      ...partRecord(),
      key: 'parameter_template:201',
      type: 'parameter_template',
      label: 'Resistance',
      target: { kind: 'parameter_template', pk: '201' },
      part_ids: [partId, otherPart],
    } as unknown as BatchRecordDto)
    const strip = screen.getByRole('checkbox', { name: 'Exclude Strip' })
    expect(strip).toBeChecked()
    expect(strip).toBeDisabled()
    expect(
      screen.getByText(/Left out: Strip\. A new category has no existing mapping/),
    ).toBeVisible()
    await pickOption(user, 'Use another template', 'Ohms')
    await pickOption(user, 'Mapping in Resistors', 'Resistors · Ohms')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(save).toHaveBeenLastCalledWith({
      kind: 'record',
      target: { kind: 'parameter_template', pk: '201' },
      operation: {
        op: 'map_template',
        template: ref(904, 'parameter_template', '202'),
        category_mappings: [ref(906, 'category_parameter', '302')],
        exclude_parts: [otherPart],
        base_parts: [partId],
      },
    })
  })
})

describe('mapping a template a Part uses through a link draft', () => {
  it('leaves that Part out and says why, so its draft link is never replaced without a base', async () => {
    const user = userEvent.setup()
    const otherPart = id(11)
    const base = batchWith()
    const batch = {
      ...base,
      observations: [
        ...base.observations,
        observation(904, 'Ohms', 'parameter_template', '202', {
          kind: 'parameter_template',
          model_type: 'part.part',
          enabled: true,
        }),
        observation(906, 'Resistors · Ohms', 'category_parameter', '302', {
          kind: 'category_parameter',
          category_id: '81',
          template_id: '202',
        }),
      ],
      catalogue_drafts: [
        ...base.catalogue_drafts,
        draft(56, 'category_parameter', { category: resistors, template: resistance }),
      ],
      parts: [
        ...base.parts,
        {
          id: otherPart,
          label: 'Strip',
          revision: '1',
          choice: {
            mode: 'create',
            spec: {
              ...spec,
              name: 'Strip',
              parameters: [
                {
                  template: resistance,
                  category_mapping: draftRef(56, 'category_parameter'),
                  value: '1k',
                },
              ],
            },
          },
        },
      ],
    } as unknown as CaptureSnapshotDto
    const save = show(batch, {
      ...partRecord(),
      key: 'parameter_template:201',
      type: 'parameter_template',
      label: 'Resistance',
      target: { kind: 'parameter_template', pk: '201' },
      part_ids: [partId, otherPart],
    } as unknown as BatchRecordDto)
    const strip = screen.getByRole('checkbox', { name: 'Exclude Strip' })
    expect(strip).toBeChecked()
    expect(strip).toBeDisabled()
    expect(screen.getByText(/Left out: Strip\. Its parameter uses a new link/)).toBeVisible()
    await pickOption(user, 'Use another template', 'Ohms')
    await pickOption(user, 'Mapping in Resistors', 'Resistors · Ohms')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(save).toHaveBeenLastCalledWith({
      kind: 'record',
      target: { kind: 'parameter_template', pk: '201' },
      operation: {
        op: 'map_template',
        template: ref(904, 'parameter_template', '202'),
        category_mappings: [ref(906, 'category_parameter', '302')],
        exclude_parts: [otherPart],
        base_parts: [partId],
      },
    })
  })
})
