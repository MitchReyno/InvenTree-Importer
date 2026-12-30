import { act, renderHook } from '@testing-library/react'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { useForm } from 'react-hook-form'
import { expect, test, vi } from 'vitest'
import { a, batch } from '#/test/operator-review'
import type { CaptureEdit } from './types'
import { useFieldEdit, useInputReport } from './useFieldEdit'

const lotOf = (from: CaptureSnapshotDto) => from.lots.find((lot) => lot.id === a)

const saved = { label: lotOf(batch)!.label, part_subject_id: lotOf(batch)!.part_subject_id }

const withLot = (next: Partial<CaptureSnapshotDto['lots'][number]>): CaptureSnapshotDto => ({
  ...batch,
  lots: batch.lots.map((lot) => (lot.id === a ? { ...lot, ...next } : lot)),
})

const edits = (opened = batch) =>
  renderHook(
    (entered: typeof saved) =>
      useFieldEdit({
        batch: opened,
        read(from) {
          const lot = lotOf(from)
          return lot ? { label: lot.label, part_subject_id: lot.part_subject_id } : null
        },
        entered,
        change: (_on, names) => ({
          kind: 'lot',
          id: a,
          ...(names.includes('label') ? { label: entered.label } : {}),
          ...(names.includes('part_subject_id')
            ? { part_subject_id: entered.part_subject_id }
            : {}),
        }),
      }),
    { initialProps: saved },
  )

test('only a field that would be saved differently is changed, until it is put back', () => {
  const { result, rerender } = edits()
  expect(result.current).toMatchObject({ changed: [], unsaved: false })
  expect(result.current.differing({ ...saved, label: 'Mine' })).toEqual(['label'])
  rerender({ ...saved, label: 'Mine' })
  expect(result.current).toMatchObject({ changed: ['label'], unsaved: true })
  rerender(saved)
  expect(result.current.unsaved).toBe(false)
})

test('a save sends and checks just those fields, and is what later edits are over', async () => {
  const { result, rerender } = edits()
  rerender({ ...saved, label: 'Mine' })
  const edit = vi.fn<CaptureEdit>(async () => false)
  await act(() => result.current.save(edit))
  expect(result.current.unsaved).toBe(true)

  const [change, , , replan] = edit.mock.calls[0]
  expect(change).toEqual({ kind: 'lot', id: a, label: 'Mine' })
  expect(replan!(withLot({ part_subject_id: null }))).toEqual({ change })
  expect(replan!(withLot({ label: 'Theirs' }))).toEqual({
    problem: expect.stringMatching(/^The label changed since you began editing/),
  })
  expect(replan!({ ...batch, lots: [] })).toEqual({
    problem: expect.stringMatching(/no longer in the batch/),
  })

  edit.mockResolvedValue(batch)
  await act(() => result.current.save(edit))
  expect(result.current.unsaved).toBe(false)
  rerender(saved)
  expect(result.current.changed).toEqual(['label'])
})

test('what is typed is reported during its own event, not after the form renders', () => {
  const report = vi.fn()
  const { result } = renderHook(() => {
    const form = useForm({ defaultValues: { label: '' } })
    useInputReport(form.watch, report, false)
    return form
  })
  act(() => {
    result.current.setValue('label', 'Mine')
    expect(report).toHaveBeenLastCalledWith({ label: 'Mine' })
  })
})

test('a form opened on something already gone has nothing to save until it is changed', () => {
  const { result, rerender } = edits({ ...batch, lots: [] })
  expect(result.current.unsaved).toBe(false)
  rerender({ ...saved, label: 'Mine' })
  expect(result.current.changed).toEqual(['label'])
})
