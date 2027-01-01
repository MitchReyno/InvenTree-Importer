import { useState } from 'react'
import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { CaptureObservationDto, CaptureSnapshotDto, LotRoundDto } from '@invimport/contracts'
import { SavingContext } from '#/context'
import { deferred } from '#/test/deferred'
import {
  LOT_1,
  PROPOSAL,
  confirmedTolerance,
  holdings,
  partBatch,
  tolerance,
  type PartChange,
} from '#/test/existing-part'
import { context, id } from '#/test/records-stage'
import { render } from '#/test/render'
import type { HeldParameter } from '#/records/part-holdings'
import { ParameterChangeEditor } from './ParameterChangeEditor'
import type { Save } from './draft'

const observation = {
  id: id(931),
  model: 'parameter_template',
  pk: '211',
  target_context_id: context,
  label: 'Tolerance',
  observed_at: '2026-12-20T10:00:00.000Z',
  mapping: { kind: 'parameter_template', model_type: 'part.part', enabled: true },
} as CaptureObservationDto

/** The batch once the page read Tolerance's template, as an earlier confirm leaves it. */
const named: CaptureSnapshotDto = {
  ...partBatch,
  observations: [...partBatch.observations, observation],
}

const rows = holdings().parameters!.rows

const held = (data: string, row_pk = '3001'): HeldParameter[] => [{ ...rows[0], row_pk, data }]

type View = {
  batch?: CaptureSnapshotDto
  change?: PartChange
  rows?: readonly HeldParameter[] | null
  save?: Save
  ready?: boolean
  report?: (dirty: boolean) => void
  filled?: boolean
  claim?: LotRoundDto
}

const report = vi.fn()
const onEdit = vi.fn()

function editor({
  batch = named,
  change = tolerance(),
  save = vi.fn(),
  ready = true,
  ...rest
}: View) {
  return (
    <ParameterChangeEditor
      batch={batch}
      change={{ ...change, template_pk: change.template_pk! }}
      partName="RES-0144"
      rows={rest.rows === undefined ? rows : rest.rows}
      blocked={null}
      unread={null}
      claim={rest.claim}
      save={save}
      disabled={false}
      ready={ready}
      report={rest.report ?? report}
      onEdit={onEdit}
      filled={rest.filled ?? false}
      onGone={() => {}}
      current
    />
  )
}

const field = () => screen.getByLabelText<HTMLInputElement>('New value for Tolerance')

const confirm = () => screen.getByRole('button', { name: 'Confirm Tolerance' })

describe('ParameterChangeEditor', () => {
  it('shows what InvenTree has beside Research’s value, and sends both when confirmed', async () => {
    const save = vi.fn(async () => true)
    const told = vi.fn()
    render(editor({ save, report: told }))
    expect(screen.getByText('InvenTree has 5%.')).toBeVisible()
    expect(screen.getByText(/Research proposes 1%\./)).toBeVisible()
    expect(confirm()).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Use Research’s value' }))
    expect(told).toHaveBeenLastCalledWith(true)
    await userEvent.click(confirm())
    // `confirmFill` (intake-server/src/capture/capture.service.ts) checks the proposal's value
    // and the base, and keeps `expected`.
    expect(save).toHaveBeenCalledExactlyOnceWith({
      kind: 'confirm_fill',
      lot_id: LOT_1,
      part_pk: '144',
      template_pk: '211',
      value: '1%',
      source: { kind: 'proposal', proposal_id: PROPOSAL },
      base: null,
      expected: { row_pk: '3001', data: '5%' },
    })
    expect(told).toHaveBeenLastCalledWith(false)
  })

  it('sends a typed value as the operator’s, trimmed', async () => {
    const save = vi.fn(async () => true)
    render(editor({ save }))
    await userEvent.type(field(), ' 2% ')
    await userEvent.click(confirm())
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ value: '2%', source: { kind: 'operator' } }),
    )
  })

  it('reads the parameter’s template before confirming one the batch hasn’t read', async () => {
    const reading = deferred<CaptureObservationDto | null>()
    const observe = vi.fn(() => reading.promise)
    const save = vi.fn(async () => true)
    render(editor({ batch: partBatch, save }), { commands: { observe } })
    await userEvent.type(field(), '2%')
    await userEvent.click(confirm())
    expect(observe).toHaveBeenCalledExactlyOnceWith('parameter_template', '211')
    expect(save).not.toHaveBeenCalled()
    // Neither a second press nor an edit may slip in while it is read.
    expect(confirm()).toBeDisabled()
    expect(field()).toBeDisabled()
    await act(async () => reading.resolve(observation))
    expect(save).toHaveBeenCalledOnce()
  })

  it('confirms nothing when the template can’t be read, and keeps the draft', async () => {
    const save = vi.fn(async () => true)
    render(editor({ batch: partBatch, save }), { commands: { observe: async () => null } })
    await userEvent.type(field(), '2%')
    await userEvent.click(confirm())
    expect(screen.getByRole('alert')).toHaveTextContent(/nothing was confirmed/)
    expect(save).not.toHaveBeenCalled()
    expect(field().value).toBe('2%')
    expect(confirm()).toBeEnabled()
  })

  it('refuses the value InvenTree already has', async () => {
    render(editor({}))
    await userEvent.type(field(), '5%')
    expect(screen.getByText('InvenTree already has 5%.')).toBeVisible()
    expect(confirm()).toBeDisabled()
  })

  it('has nothing to offer when Research proposes what InvenTree has', () => {
    render(editor({ rows: held('1%') }))
    expect(screen.getByText('Nothing to change')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Use Research’s value' })).toBeNull()
  })

  it('clears a confirmed change, naming the value it replaced, even with InvenTree unread', async () => {
    const save = vi.fn(async () => true)
    render(editor({ change: confirmedTolerance(), rows: null, ready: false, save }))
    expect(
      screen.getByText('One approval changes Tolerance from 5% to 1% on RES-0144.'),
    ).toBeVisible()
    expect(field()).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Clear Tolerance' }))
    expect(save).toHaveBeenCalledExactlyOnceWith({
      kind: 'confirm_fill',
      lot_id: LOT_1,
      part_pk: '144',
      template_pk: '211',
      value: null,
      source: { kind: 'operator' },
      base: '1%',
      expected: { row_pk: '3001', data: '5%' },
    })
  })

  it('says when InvenTree’s value moved after it was confirmed, and confirms it again', async () => {
    const save = vi.fn(async () => true)
    render(editor({ change: confirmedTolerance(), rows: held('2%'), save }))
    expect(
      screen.getByText(/InvenTree now has 2%, not the 5% this was confirmed over/),
    ).toBeVisible()
    expect(screen.getByText('Needs confirming again')).toBeVisible()
    expect(screen.queryByText('Confirmed')).toBeNull()
    // The change as it was confirmed would contradict that.
    expect(screen.queryByText(/One approval changes Tolerance/)).toBeNull()
    await userEvent.click(confirm())
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        value: '1%',
        base: '1%',
        expected: { row_pk: '3001', data: '2%' },
      }),
    )
  })

  const changed = (change: Partial<PartChange['last_planned'] & object> = {}) =>
    confirmedTolerance('5%', {
      last_planned: {
        round_number: '2',
        run_id: null,
        outcome: 'made',
        planned: '1%',
        ...change,
      },
    })

  it('confirms again, unchanged, a value a round set and someone put back', async () => {
    const save = vi.fn(async () => true)
    render(editor({ change: changed(), rows: held('5%'), save }))
    expect(screen.getByText('Undone in InvenTree')).toBeVisible()
    expect(
      screen.getByText('Round 2 set 1%. InvenTree now has 5%. Confirm 1% again, or clear it.'),
    ).toBeVisible()
    const button = screen.getByRole('button', { name: 'Confirm Tolerance again' })
    expect(button).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Clear Tolerance' })).toBeEnabled()
    await userEvent.click(button)
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        value: '1%',
        base: '1%',
        expected: { row_pk: '3001', data: '5%' },
      }),
    )
  })

  it('can confirm again after a refusal, which changes nothing it shows', async () => {
    const save = vi.fn<Save>(async () => false)
    render(editor({ change: changed(), rows: held('5%'), save }))

    const button = () => screen.getByRole('button', { name: 'Confirm Tolerance again' })

    await userEvent.click(button())
    expect(field()).toHaveValue('1%')
    expect(screen.getByText('Undone in InvenTree')).toBeVisible()
    save.mockResolvedValue(true)
    await userEvent.click(button())
    expect(save).toHaveBeenCalledTimes(2)
    expect(save.mock.calls[1]).toEqual(save.mock.calls[0])
  })

  it('keeps a typed value through a refusal, and while InvenTree is read again', async () => {
    const save = vi.fn<Save>(async () => false)
    const props = { change: changed(), rows: held('5%'), save }
    const { rerender } = render(editor(props))
    await userEvent.clear(field())
    await userEvent.type(field(), '2%')
    await userEvent.click(confirm())
    expect(field()).toHaveValue('2%')
    // The rows go while they are read, then come back as they were.
    rerender(editor({ ...props, rows: null, ready: false }))
    expect(field()).toHaveValue('2%')
    expect(confirm()).toBeDisabled()
    rerender(editor(props))
    expect(field()).toHaveValue('2%')
    expect(screen.queryByRole('group', { name: /changed since you started/ })).toBeNull()
    expect(confirm()).toBeEnabled()
  })

  it('offers another value for a refused one, and confirms nothing for an added lot', () => {
    const refused = changed({ outcome: 'not_made', rejected: true })
    const { unmount } = render(editor({ change: refused }))
    expect(screen.getByText(/^InvenTree refused 1%\. Confirm another value/)).toBeVisible()
    expect(field()).toBeEnabled()
    unmount()

    const claim = { round_number: '3', run_id: null, outcome: 'made', live: true } as const
    render(editor({ change: refused, claim }))
    expect(screen.getByText('InvenTree refused 1%.')).toBeVisible()
    expect(field()).toBeDisabled()
    expect(confirm()).toBeDisabled()
  })

  it.each([
    ['undone since a round set it', changed({ outcome: 'made' }), '5%'],
    ['moved since it was confirmed', confirmedTolerance(), '7%'],
    [
      'never set, and moved since',
      changed({ outcome: 'not_made', conflict: 'existing_value_changed' }),
      '7%',
    ],
  ])('says once what InvenTree has for a value %s', (_case, change, now) => {
    const { container } = render(editor({ change, rows: held(now) }))
    expect(container.textContent.match(/InvenTree (now )?has/g)).toHaveLength(1)
    expect(container.textContent).toContain(`has ${now}`)
  })

  it('says once that the Part no longer has the parameter, and offers only to clear it', () => {
    const { container } = render(editor({ change: changed({ outcome: 'made' }), rows: [] }))
    expect(
      screen.getByText(/InvenTree no longer has it\. Clear it before approving\.$/),
    ).toBeVisible()
    expect(container).not.toHaveTextContent('no such parameter')
    expect(confirm()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Clear Tolerance' })).toBeEnabled()
  })

  it('keeps a draft for a lot a round then took, which can only be discarded', async () => {
    const view = render(editor({}))
    await userEvent.type(field(), '2%')
    const claim = { round_number: '3', run_id: null, outcome: 'waiting', live: true } as const
    view.rerender(editor({ claim }))
    expect(field()).toHaveValue('2%')
    expect(field()).toBeDisabled()
    expect(confirm()).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Discard Tolerance' }))
    expect(field()).toHaveValue('')
  })

  it('says when InvenTree already has a confirmed value, with nothing to confirm', () => {
    render(editor({ change: confirmedTolerance(), rows: held('1%') }))
    expect(screen.getByText('InvenTree has this already')).toBeVisible()
    expect(screen.getByText('Nothing is left to do here.')).toBeVisible()
    expect(screen.queryByText('Confirmed')).toBeNull()
    expect(screen.queryByText(/One approval/)).toBeNull()
    expect(confirm()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Clear Tolerance' })).toBeEnabled()
  })

  it('leaves only Clear for a confirmed change whose parameter InvenTree no longer has', () => {
    render(editor({ change: confirmedTolerance(), rows: [] }))
    expect(screen.getByText(/has no such parameter in InvenTree/)).toBeVisible()
    expect(screen.getByText('Needs clearing')).toBeVisible()
    expect(field()).toBeDisabled()
    expect(confirm()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Clear Tolerance' })).toBeEnabled()
  })

  it('waits when InvenTree’s value moves under a draft, until the operator chooses', async () => {
    const save = vi.fn(async () => true)
    const { rerender } = render(editor({ save }))
    await userEvent.type(field(), '3%')
    rerender(editor({ save, rows: held('2%') }))
    expect(
      screen.getByRole('group', { name: 'Tolerance changed since you started editing' }),
    ).toHaveTextContent('now 2% in InvenTree, with nothing confirmed')
    expect(confirm()).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }))
    await userEvent.click(confirm())
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ value: '3%', expected: { row_pk: '3001', data: '2%' } }),
    )
  })

  it('waits when another tab confirms a value under a draft', async () => {
    const { rerender } = render(editor({}))
    await userEvent.type(field(), '3%')
    rerender(editor({ change: confirmedTolerance() }))
    expect(
      screen.getByRole('group', { name: 'Tolerance changed since you started editing' }),
    ).toHaveTextContent('now 5% in InvenTree, with 1% confirmed')
    expect(confirm()).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Take the new value' }))
    expect(field().value).toBe('1%')
  })

  // `requireFillBase` (intake-server/src/capture/capture.service.ts) refuses a change whose base
  // isn't the parameter's one confirmation, a value to fill included.
  it('waits for an earlier value to fill to be cleared, keeping a draft', async () => {
    const { rerender } = render(editor({}))
    await userEvent.type(field(), '3%')
    rerender(editor({ filled: true }))
    expect(screen.getByText(/Clear it under “What approval can add”/)).toBeVisible()
    expect(field()).toBeDisabled()
    expect(field().value).toBe('3%')
    expect(confirm()).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Discard Tolerance' }))
    expect(field().value).toBe('')
    rerender(editor({}))
    expect(field()).toBeEnabled()
  })

  it('confirms nothing on a read of InvenTree that isn’t current', async () => {
    render(editor({ ready: false }))
    await userEvent.type(field(), '3%')
    expect(confirm()).toBeDisabled()
  })

  it('changes nothing while another record save runs', () => {
    render(
      <SavingContext.Provider value={{ saving: true, setSaving: () => {} }}>
        {editor({ change: confirmedTolerance(), rows: held('2%') })}
      </SavingContext.Provider>,
    )
    expect(confirm()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Clear Tolerance' })).toBeDisabled()
  })

  it('follows its own confirmed value once the batch has it', async () => {
    function Page() {
      const [change, setChange] = useState(tolerance())

      const save = async () => {
        setChange(confirmedTolerance())
        return true
      }

      return editor({ change, save })
    }

    render(<Page />)
    await userEvent.click(screen.getByRole('button', { name: 'Use Research’s value' }))
    await userEvent.click(confirm())
    expect(field().value).toBe('1%')
    expect(confirm()).toBeDisabled()
    expect(screen.queryByRole('group')).toBeNull()
  })
})
