import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { ReloadContext } from '#/context'
import { RecordDetail } from './RecordDetail'

const id = (n: number) => `0b6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

const lotId = id(101)
const batch = {
  ...EMPTY_CAPTURE,
  id: id(1),
  revision: '9',
  archived: false,
  target_context_id: id(3),
  defaults: { quantity: { mode: 'unset' }, location: { mode: 'unset' } },
  parts: [],
  lots: [],
  observations: [],
  notes: [],
} as unknown as CaptureSnapshotDto

const report = vi.fn()

const reportFor = () => report

function target(fill: object): BatchRecordDto {
  return {
    key: `part:${id(12)}`,
    type: 'part',
    label: 'MCU-0012',
    state: 'exists',
    target: null,
    fields: [],
    part_ids: [id(12)],
    lot_ids: [lotId],
    decision: null,
    mapped: { model: 'part', pk: '12' },
    match_target: { decision: 'fill_gaps', part_pk: '12', name: 'MCU-0012', lot_ids: [lotId] },
    fills: [
      {
        kind: 'parameter',
        label: 'Flash',
        state: 'needs_confirmation',
        detail: 'Research proposes 32 KB; confirm it, or enter the value.',
        lot_id: lotId,
        part_pk: '12',
        template_pk: '205',
        proposed: { value: '32 KB', proposal_id: id(750) },
        ...fill,
      },
    ],
  } as unknown as BatchRecordDto
}

describe('ParameterFillEditor', () => {
  it('confirms Research’s value as the proposal’s, reporting the draft to the guard', async () => {
    const save = vi.fn(async () => true)
    const report = vi.fn()
    render(
      <RecordDetail
        batch={batch}
        record={target({})}
        save={save}
        disabled={false}
        reportFor={() => report}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Use Research’s value' }))
    expect(report).toHaveBeenLastCalledWith(true)
    await userEvent.click(screen.getByRole('button', { name: 'Confirm Flash' }))
    expect(save).toHaveBeenCalledWith({
      kind: 'confirm_fill',
      lot_id: lotId,
      part_pk: '12',
      template_pk: '205',
      value: '32 KB',
      source: { kind: 'proposal', proposal_id: id(750) },
      base: null,
    })
  })

  it('shows Research’s value with its level, sources and reason', async () => {
    render(
      <RecordDetail
        batch={batch}
        record={target({
          proposed: {
            value: '32 KB',
            proposal_id: id(750),
            confidence: 'medium',
            stated_reason: 'The datasheet covers this part ',
            sources: {
              count: 0,
              kinds: [],
              entries: [],
              conflict: false,
              conflicting: 0,
              others: [],
            },
          },
        })}
        save={vi.fn()}
        disabled={false}
        reportFor={() => vi.fn()}
      />,
    )

    await userEvent.click(
      screen.getByRole('button', { name: 'Flash: Medium confidence, no sources. Show details.' }),
    )
    expect(screen.getByText('The datasheet covers this part.')).toBeVisible()
  })

  it('confirms a typed value as the operator’s, and clears a confirmed one', async () => {
    const save = vi.fn(async () => true)
    const { unmount } = render(
      <RecordDetail
        batch={batch}
        record={target({})}
        save={save}
        disabled={false}
        reportFor={() => vi.fn()}
      />,
    )
    await userEvent.type(screen.getByLabelText('Flash to fill'), '64 KB')
    await userEvent.click(screen.getByRole('button', { name: 'Confirm Flash' }))
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ value: '64 KB', source: { kind: 'operator' } }),
    )
    unmount()
    const confirmed = target({
      state: 'ready',
      confirmed: { value: '64 KB', source: { kind: 'operator' } },
    })
    render(
      <RecordDetail
        batch={batch}
        record={confirmed}
        save={save}
        disabled={false}
        reportFor={() => vi.fn()}
      />,
    )
    expect(screen.getByLabelText<HTMLInputElement>('Flash to fill').value).toBe('64 KB')
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ value: null, source: { kind: 'operator' }, base: '64 KB' }),
    )
  })

  it('keeps the draft after a revision conflict and offers to load current values', async () => {
    const save = vi.fn(async () => false)
    const reload = vi.fn(async () => true)
    render(
      <ReloadContext.Provider value={reload}>
        <RecordDetail
          batch={batch}
          record={target({})}
          save={save}
          disabled={false}
          reportFor={() => vi.fn()}
        />
      </ReloadContext.Provider>,
    )
    await userEvent.type(screen.getByLabelText('Flash to fill'), '64 KB')
    await userEvent.click(screen.getByRole('button', { name: 'Confirm Flash' }))
    expect(screen.getByLabelText<HTMLInputElement>('Flash to fill').value).toBe('64 KB')
    await userEvent.click(
      screen.getByRole('button', { name: 'Load current values, keep this draft' }),
    )
    expect(reload).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText<HTMLInputElement>('Flash to fill').value).toBe('64 KB')
  })

  it('waits for the operator when another value was confirmed over the one they saw', async () => {
    const save = vi.fn(async () => true)

    const view = (value: string) => (
      <RecordDetail
        batch={batch}
        record={target({ confirmed: { value, source: { kind: 'operator' } } })}
        save={save}
        disabled={false}
        reportFor={reportFor}
      />
    )

    const { rerender } = render(view('32 KB'))
    const field = screen.getByLabelText('Flash to fill')
    await userEvent.clear(field)
    await userEvent.type(field, '64 KB')
    rerender(view('128 KB'))

    const changed = screen.getByRole('group', { name: 'Flash changed since you started editing' })
    expect(changed).toHaveTextContent('now 128 KB')
    expect(screen.getByRole('button', { name: 'Confirm Flash' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirm Flash' }))
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ value: '64 KB', base: '128 KB' }),
    )
  })
})
