import { EMPTY_CAPTURE, nextCapture } from '@invimport/contracts/testing'
import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type {
  BatchRecordDto,
  CaptureObservationDto,
  CaptureSnapshotDto,
} from '@invimport/contracts'
import { category } from '#/components/capture/fixtures/category-catalogue'
import { deferred } from '#/test/deferred'
import { observationOf, renderGaining } from '#/test/inventree-picks'
import { readBatch, ref } from '#/test/records-stage'
import { render } from '#/test/render'
import { listedOptions, picker, pickOption } from '#/test/picker'
import { CatalogueDraftEditor } from './CatalogueDraftEditor'
import { RecordDetail } from './RecordDetail'
import type { Save } from './draft'

const id = (n: number) => `0b6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

const draftId = id(51)

const batchWith = (value: object, version: string) =>
  ({
    ...EMPTY_CAPTURE,
    id: id(1),
    revision: version,
    archived: false,
    target_context_id: id(3),
    defaults: { location: { mode: 'unset' } },
    parts: [],
    lots: [],
    observations: [],
    catalogue_drafts: [
      {
        draft_id: draftId,
        kind: 'parameter_template',
        value: { name: 'Tolerance', units: '%', choices: [], checkbox: false, ...value },
        version,
        actor_id: id(2),
        created_at: '2026-12-11T00:00:00.000Z',
      },
    ],
  }) as unknown as CaptureSnapshotDto

const record = {
  key: `parameter_template:draft:${draftId}`,
  type: 'parameter_template',
  label: 'Tolerance (new)',
  state: 'new',
  target: null,
  fields: [],
  part_ids: [],
  lot_ids: [],
  decision: null,
  catalogue_draft: { draft_id: draftId, kind: 'parameter_template' },
  catalogue_unapplied: true,
} as unknown as BatchRecordDto

function detail(batch: CaptureSnapshotDto, save = vi.fn(async () => true)) {
  return (
    <RecordDetail
      batch={batch}
      record={record}
      save={save}
      disabled={false}
      reportFor={() => vi.fn()}
    />
  )
}

describe('CatalogueDraftEditor', () => {
  it('says the deployment can’t create it, and saves a change with the value it started from', async () => {
    const user = userEvent.setup()
    const save = vi.fn(async () => true)
    render(detail(batchWith({}, '4'), save))
    const card = screen.getByRole('region', { name: 'Tolerance (new)' })
    expect(card).toHaveTextContent('Not created by this deployment')
    const units = within(card).getByRole('textbox', { name: 'Units' })
    await user.clear(units)
    await user.type(units, 'ppm')
    await user.click(within(card).getByRole('button', { name: 'Save' }))
    expect(save).toHaveBeenLastCalledWith({
      kind: 'catalogue_draft',
      op: 'update',
      draft_id: draftId,
      update: { kind: 'parameter_template', set: { units: 'ppm' }, base: { units: '%' } },
    })
  })

  it('shows fields saved meanwhile, and taking one new value keeps the other edits', async () => {
    const user = userEvent.setup()
    const save = vi.fn(async () => true)
    const view = render(detail(batchWith({}, '4'), save))

    const field = (name: string) => screen.getByRole('textbox', { name })

    await user.clear(field('Name'))
    await user.type(field('Name'), 'Tol.')
    await user.clear(field('Units'))
    await user.type(field('Units'), 'ppm')
    // Another editor saves the units and the choices.
    view.rerender(detail(batchWith({ units: 'V', choices: ['1', '5'] }, '5'), save))
    // A field left alone shows the value saved now.
    expect(field('Choices')).toHaveValue('1, 5')
    const units = screen.getByRole('group', { name: 'Units changed since you started editing' })
    expect(units).toHaveTextContent('now V.')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    await user.click(within(units).getByRole('button', { name: 'Take the new value' }))
    expect(field('Units')).toHaveValue('V')
    expect(field('Name')).toHaveValue('Tol.')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(save).toHaveBeenLastCalledWith({
      kind: 'catalogue_draft',
      op: 'update',
      draft_id: draftId,
      update: { kind: 'parameter_template', set: { name: 'Tol.' }, base: { name: 'Tolerance' } },
    })
  })

  it('keeping mine sends my value over the one saved meanwhile', async () => {
    const user = userEvent.setup()
    const save = vi.fn(async () => true)
    const view = render(detail(batchWith({}, '4'), save))

    const units = () => screen.getByRole('textbox', { name: 'Units' })

    await user.clear(units())
    await user.type(units(), 'ppm')
    view.rerender(detail(batchWith({ units: 'V', name: 'Tol.' }, '5'), save))
    await user.click(screen.getByRole('button', { name: 'Keep mine' }))
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Tol.')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(save).toHaveBeenLastCalledWith({
      kind: 'catalogue_draft',
      op: 'update',
      draft_id: draftId,
      update: { kind: 'parameter_template', set: { units: 'ppm' }, base: { units: 'V' } },
    })
  })

  it('takes choices with spaces and commas as typed, and sends them trimmed', async () => {
    const user = userEvent.setup()
    const save = vi.fn(async () => true)
    render(detail(batchWith({}, '4'), save))

    const field = (name: string) => screen.getByRole('textbox', { name })

    await user.type(field('Choices'), '1 %, 5 %, ')
    expect(field('Choices')).toHaveValue('1 %, 5 %, ')
    await user.clear(field('Name'))
    await user.type(field('Name'), '  Tolerance band ')
    await user.clear(field('Units'))
    await user.type(field('Units'), '   ')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(save).toHaveBeenLastCalledWith({
      kind: 'catalogue_draft',
      op: 'update',
      draft_id: draftId,
      update: {
        kind: 'parameter_template',
        set: { name: 'Tolerance band', units: null, choices: ['1 %', '5 %'] },
        base: { name: 'Tolerance', units: '%', choices: [] },
      },
    })
  })

  it('says which field won’t save, and sends nothing', async () => {
    const user = userEvent.setup()
    const save = vi.fn(async () => true)
    render(detail(batchWith({}, '4'), save))

    const field = (name: string) => screen.getByRole('textbox', { name })

    await user.clear(field('Name'))
    await user.type(field('Name'), '   ')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a name.')
    await user.type(field('Choices'), 'a, b, a')
    await user.type(field('Name'), 'Mode')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Each choice must be different: a is listed twice.',
    )
    expect(save).not.toHaveBeenCalled()
  })

  it('moves a category draft under another category, from the parent it had', async () => {
    const user = userEvent.setup()
    const save = vi.fn(async () => true)

    const categoryDraft = (n: number, name: string) => ({
      draft_id: id(n),
      kind: 'category',
      value: { name, parent: null },
      version: '4',
      actor_id: id(2),
      created_at: '2026-12-11T00:00:00.000Z',
    })

    const batch = {
      ...batchWith({}, '4'),
      observations: [
        {
          id: id(901),
          label: 'Resistors',
          model: 'category',
          pk: '81',
          target_context_id: id(3),
          mapping: { kind: 'category' },
          // A parent may hold only subcategories, where a Part can't go.
          structural: true,
        },
      ],
      catalogue_drafts: [categoryDraft(50, 'Film'), categoryDraft(52, 'Thin')],
    } as unknown as CaptureSnapshotDto
    render(
      <RecordDetail
        batch={batch}
        record={
          {
            ...record,
            key: `category:draft:${id(52)}`,
            type: 'category',
            label: 'Thin (new)',
            catalogue_draft: { draft_id: id(52), kind: 'category' },
          } as unknown as BatchRecordDto
        }
        save={save}
        disabled={false}
        reportFor={() => vi.fn()}
      />,
    )
    await user.click(picker('Parent category'))
    // A category can't be its own parent.
    expect(listedOptions()).toEqual(['Top level', 'Resistors', 'Film (new)'])
    expect(screen.getByText(/InvenTree can’t be searched/)).toBeVisible()
    await user.click(screen.getByRole('option', { name: 'Resistors' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(save).toHaveBeenLastCalledWith({
      kind: 'catalogue_draft',
      op: 'update',
      draft_id: id(52),
      update: {
        kind: 'category',
        set: {
          parent: {
            observation_id: id(901),
            target_context_id: id(3),
            model: 'category',
            pk: '81',
          },
        },
        base: { parent: null },
      },
    })
  })

  it('retires the draft at the version shown', async () => {
    const user = userEvent.setup()
    const save = vi.fn(async () => true)
    render(detail(batchWith({}, '4'), save))
    await user.click(screen.getByRole('button', { name: 'Retire this draft' }))
    expect(save).toHaveBeenLastCalledWith({
      kind: 'catalogue_draft',
      op: 'retire',
      draft_id: draftId,
      base: '4',
    })
  })
})

describe('creating a proposed manufacturer as a draft', () => {
  const partId = id(10)
  const company = {
    observation_id: id(909),
    target_context_id: id(3),
    model: 'company',
    pk: '12',
  }
  const batch = {
    ...batchWith({}, '4'),
    parts: [
      {
        id: partId,
        label: 'Reel',
        revision: '1',
        choice: {
          mode: 'create',
          spec: {
            name: 'Thin film resistor',
            category: {
              observation_id: id(901),
              target_context_id: id(3),
              model: 'category',
              pk: '81',
            },
            parameters: [],
            manufacturer: { company, mpn: 'R-9' },
            supplier: null,
            tags: [],
          },
        },
      },
    ],
  } as unknown as CaptureSnapshotDto

  const proposed = (canCreate: boolean) =>
    ({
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
        ...(canCreate ? { can_create: true } : {}),
      },
    }) as unknown as BatchRecordDto

  it('drafts it and makes it the Part’s maker in one save, from the maker the page showed', async () => {
    const user = userEvent.setup()
    const save = vi.fn<(change: unknown) => Promise<boolean>>(async () => true)
    render(
      <RecordDetail
        batch={batch}
        record={proposed(true)}
        save={save}
        disabled={false}
        reportFor={() => vi.fn()}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Create GCT as a new manufacturer' }))
    const change = save.mock.lastCall![0] as unknown as {
      drafts: { draft_id: string; kind: string; value: object }[]
      then: object
    }
    expect(change.drafts).toEqual([
      { draft_id: expect.any(String), kind: 'manufacturer', value: { name: 'GCT' } },
    ])
    expect(change.then).toEqual({
      kind: 'record',
      target: { kind: 'manufacturer_part', part_subject_id: partId },
      operation: {
        op: 'set_mpn',
        company: { draft_id: change.drafts[0].draft_id, kind: 'manufacturer' },
        mpn: 'R-10',
        base: { company, mpn: 'R-9' },
      },
    })
  })

  it('offers no create where the deployment can’t create one, and says why', () => {
    render(
      <RecordDetail
        batch={batch}
        record={proposed(false)}
        save={vi.fn()}
        disabled={false}
        reportFor={() => vi.fn()}
      />,
    )
    expect(screen.queryByRole('button', { name: /^Create GCT/ })).toBeNull()
    expect(screen.getByText('Decision detail from the records read.')).toBeVisible()
  })
})

it('a parent saved elsewhere while one is read is never replaced unasked', async () => {
  const save = vi.fn<Save>(async () => true)
  const fuses = category('77', 'Fuses')
  const slow = deferred<CaptureObservationDto | null>()

  /** The draft saved under a parent, which gives it the batch's new revision (`retain`). */
  const under = (before: CaptureSnapshotDto, n: number) =>
    nextCapture(before, { events: 1, batch: 1 }, (read) => ({
      ...read,
      catalogue_drafts: [
        {
          draft_id: draftId,
          kind: 'category',
          value: { name: 'Film', parent: ref(n, 'category') },
          version: read.revision,
          actor_id: read.actor_id,
          created_at: '2026-12-11T00:00:00.000Z',
        },
      ],
    }))

  const { user, change } = renderGaining(
    (shown) => (
      <CatalogueDraftEditor
        batch={shown}
        draftId={draftId}
        unapplied={false}
        save={save}
        disabled={false}
        report={vi.fn()}
      />
    ),
    {
      batch: under(readBatch, 901),
      inventree: [fuses],
      read: () => slow.promise,
    },
  )
  await pickOption(user, 'Parent category', /Fuses/)
  change((now) => under(now, 902))
  const found = observationOf(fuses, readBatch)
  await act(async () => slow.resolve(found))
  expect(screen.getByRole('group', { name: /^Parent/ })).toHaveTextContent('now Capacitors')
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  await user.click(screen.getByRole('button', { name: 'Keep mine' }))
  await user.click(screen.getByRole('button', { name: 'Save' }))
  expect(save.mock.calls[0]?.[0]).toMatchObject({
    update: { set: { parent: { observation_id: found.id } }, base: { parent: { pk: '82' } } },
  })
})
