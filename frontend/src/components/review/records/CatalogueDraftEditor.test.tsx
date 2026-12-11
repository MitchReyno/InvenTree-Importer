import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { RecordDetail } from './RecordDetail'

const id = (n: number) => `0b6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

const draftId = id(51)

const batchWith = (value: object, version: string) =>
  ({
    id: id(1),
    revision: version,
    archived: false,
    target_context_id: id(3),
    defaults: { quantity: { mode: 'unset' }, location: { mode: 'unset' } },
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
  it('says the deployment can’t create it yet, and saves a change with the value it started from', async () => {
    const user = userEvent.setup()
    const save = vi.fn(async () => true)
    render(detail(batchWith({}, '4'), save))
    const card = screen.getByRole('region', { name: 'Tolerance (new)' })
    expect(card).toHaveTextContent('Not created by this deployment yet')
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

  it('blocks Save on a field saved meanwhile until the operator keeps theirs or takes the new value', async () => {
    const user = userEvent.setup()
    const save = vi.fn(async () => true)
    const view = render(detail(batchWith({}, '4'), save))

    const units = () => screen.getByRole('textbox', { name: 'Units' })

    await user.clear(units())
    await user.type(units(), 'ppm')
    // Another editor saves the units and the name.
    view.rerender(detail(batchWith({ units: 'V', name: 'Tol.' }, '5'), save))
    expect(screen.getByText(/Units changed since you started editing: now V\./)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Keep mine' }))
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Tol.')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    // Only the field the operator typed is sent, over the value saved now.
    expect(save).toHaveBeenLastCalledWith({
      kind: 'catalogue_draft',
      op: 'update',
      draft_id: draftId,
      update: { kind: 'parameter_template', set: { units: 'ppm' }, base: { units: 'V' } },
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
