import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureObservationDto, CaptureSnapshotDto } from '@invimport/contracts'
import { pickOption, picker } from '#/test/picker'
import { batch as records, partA, partB, ref } from '#/test/records-stage'
import { deferred } from '#/test/deferred'
import { observationOf, renderGaining, supplier, unanswered } from '#/test/inventree-picks'
import { render } from '#/test/render'
import { CompanyEditor } from './CompanyEditor'
import type { Save } from './draft'

const batch = records as unknown as CaptureSnapshotDto

function show(saved = true) {
  const save = vi.fn<Save>(async () => saved)
  const report = vi.fn()

  const editor = (given: CaptureSnapshotDto) => (
    <CompanyEditor
      batch={given}
      role="supplier"
      pk="12"
      save={save}
      disabled={false}
      report={report}
    />
  )

  const { rerender } = render(editor(batch))

  return { report, save, update: (given: CaptureSnapshotDto) => rerender(editor(given)) }
}

/** The batch with only Part A using the supplier. */
const onlyA = {
  ...batch,
  parts: batch.parts.map((part) =>
    part.id === partB ? { ...part, choice: { mode: 'unset' as const } } : part,
  ),
}

const saveButton = () => screen.getByRole('button', { name: 'Save' })

test('only other companies of the same role are offered', async () => {
  show()
  expect(saveButton()).toBeDisabled()
  await userEvent.click(picker('Use another supplier'))

  // Yageo is the one being replaced, and Vishay is only a manufacturer.
  expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
    'Not chosen',
    'DigiKey (#602)',
  ])
})

test('the choice is saved over every Part using the company', async () => {
  const { report, save } = show()
  await pickOption(userEvent.setup(), 'Use another supplier', 'DigiKey (#602)')
  expect(report).toHaveBeenLastCalledWith(true)
  await userEvent.click(saveButton())

  expect(save.mock.calls).toEqual([
    [
      {
        kind: 'record',
        target: { kind: 'company', role: 'supplier', pk: '12' },
        operation: {
          op: 'map_to_existing',
          reference: ref(911, 'company'),
          base_parts: [partA, partB],
        },
      },
    ],
  ])
  expect(report).toHaveBeenLastCalledWith(false)
  expect(saveButton()).toBeDisabled()
})

test('a Part that began using it since the choice is changed only once kept', async () => {
  const { save, update } = show()
  update(onlyA)
  await pickOption(userEvent.setup(), 'Use another supplier', 'DigiKey (#602)')
  update(batch)
  expect(saveButton()).toBeDisabled()
  expect(
    screen.getByRole('group', {
      name: 'Parts using this supplier changed since you started editing',
    }),
  ).toHaveTextContent('now also used by Ceramic capacitor')

  await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }))
  await userEvent.click(saveButton())
  expect(save.mock.calls[0]?.[0]).toMatchObject({ operation: { base_parts: [partA, partB] } })
})

test('clearing the choice leaves nothing to save', async () => {
  const { report } = show()
  const user = userEvent.setup()
  await pickOption(user, 'Use another supplier', 'DigiKey (#602)')
  await pickOption(user, 'Use another supplier', 'Not chosen')

  expect(saveButton()).toBeDisabled()
  expect(report).toHaveBeenLastCalledWith(false)
})

test('a refused save keeps the choice', async () => {
  const { report } = show(false)
  await pickOption(userEvent.setup(), 'Use another supplier', 'DigiKey (#602)')
  await userEvent.click(saveButton())
  expect(saveButton()).toBeEnabled()
  expect(report).toHaveBeenLastCalledWith(true)
})

test('a company found in InvenTree is read into the batch and used', async () => {
  const save = vi.fn<Save>(async () => true)
  const { user } = renderGaining(
    (shown) => (
      <CompanyEditor
        batch={shown}
        role="supplier"
        pk="12"
        save={save}
        disabled={false}
        report={vi.fn()}
      />
    ),
    { batch, inventree: [supplier('12', 'Yageo'), supplier('700', 'Mouser')] },
  )
  await user.click(picker('Use another supplier'))
  await screen.findByRole('option', { name: 'Mouser (#700)' })
  // Nor is the one being replaced offered from InvenTree.
  expect(screen.queryByRole('option', { name: /^Yageo/ })).toBeNull()
  await user.keyboard('{Escape}')
  await pickOption(user, 'Use another supplier', 'Mouser (#700)')
  await user.click(saveButton())
  expect(save.mock.calls[0]?.[0]).toMatchObject({
    operation: { op: 'map_to_existing', reference: { model: 'company', pk: '700' } },
  })
})

test('the newer Parts can’t be taken or kept while a company is being read', async () => {
  const { user, change } = renderGaining(
    (shown) => (
      <CompanyEditor
        batch={shown}
        role="supplier"
        pk="12"
        save={vi.fn()}
        disabled={false}
        report={vi.fn()}
      />
    ),
    { batch: onlyA, inventree: [supplier('700', 'Mouser')], read: unanswered },
  )
  await pickOption(user, 'Use another supplier', 'DigiKey (#602)')
  change((now) => ({ ...now, parts: batch.parts }))
  expect(screen.getByRole('button', { name: 'Take the new value' })).toBeEnabled()
  await pickOption(user, 'Use another supplier', 'Mouser (#700)')
  expect(screen.getByRole('button', { name: 'Take the new value' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Keep mine' })).toBeDisabled()
})

test('a company being read counts as unsaved until it is the choice, so the Parts seen are kept', async () => {
  const slow = deferred<CaptureObservationDto | null>()
  const mouser = supplier('700', 'Mouser')
  const report = vi.fn()
  const { user } = renderGaining(
    (shown) => (
      <CompanyEditor
        batch={shown}
        role="supplier"
        pk="12"
        save={vi.fn()}
        disabled={false}
        report={report}
      />
    ),
    { batch, inventree: [mouser], read: () => slow.promise },
  )
  report.mockClear()
  await pickOption(user, 'Use another supplier', 'Mouser (#700)')
  await waitFor(() => expect(report).toHaveBeenLastCalledWith(true))
  await act(async () => slow.resolve(observationOf(mouser, batch)))
  expect(report).not.toHaveBeenCalledWith(false)
})

test('a company that can’t be read leaves nothing unsaved', async () => {
  const report = vi.fn()
  const { user } = renderGaining(
    (shown) => (
      <CompanyEditor
        batch={shown}
        role="supplier"
        pk="12"
        save={vi.fn()}
        disabled={false}
        report={report}
      />
    ),
    { batch, inventree: [supplier('700', 'Mouser')], read: async () => null },
  )
  await pickOption(user, 'Use another supplier', 'Mouser (#700)')
  expect(await screen.findByText(/could not be read/)).toBeVisible()
  await waitFor(() => expect(report).toHaveBeenLastCalledWith(false))
})

test('a Part that began using it during the read is changed only once kept', async () => {
  const slow = deferred<CaptureObservationDto | null>()
  const mouser = supplier('700', 'Mouser')
  const { user, change } = renderGaining(
    (shown) => (
      <CompanyEditor
        batch={shown}
        role="supplier"
        pk="12"
        save={vi.fn()}
        disabled={false}
        report={vi.fn()}
      />
    ),
    { batch: onlyA, inventree: [mouser], read: () => slow.promise },
  )
  await pickOption(user, 'Use another supplier', 'Mouser (#700)')
  change((now) => ({ ...now, parts: batch.parts }))
  await act(async () => slow.resolve(observationOf(mouser, batch)))
  expect(saveButton()).toBeDisabled()
  expect(screen.getByRole('group', { name: /^Parts using this supplier/ })).toHaveTextContent(
    'now also used by Ceramic capacitor',
  )
})
