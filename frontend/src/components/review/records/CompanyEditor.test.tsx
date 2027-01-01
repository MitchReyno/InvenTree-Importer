import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureObservationDto, CaptureSnapshotDto } from '@invimport/contracts'
import { deferred } from '#/test/deferred'
import { observationOf, readId, renderGaining, supplier } from '#/test/inventree-picks'
import { listedOptions, pickerText, pickOption, picker, searchAndPick } from '#/test/picker'
import { batch as records, partA, partB, readBatch, ref } from '#/test/records-stage'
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
  const onlyA = {
    ...batch,
    parts: batch.parts.map((part) =>
      part.id === partB ? { ...part, choice: { mode: 'unset' as const } } : part,
    ),
  }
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

const mouser = supplier('700', 'Mouser')

/** The batch before a Part had anything chosen. */
const without = (from: CaptureSnapshotDto, partId: string): CaptureSnapshotDto => ({
  ...from,
  parts: from.parts.map((part) =>
    part.id === partId ? { ...part, choice: { mode: 'unset' as const } } : part,
  ),
})

/** The form over a batch where only Part A uses Yageo, and a read of Mouser the test ends. */
function searching() {
  const save = vi.fn<Save>(async () => true)
  const report = vi.fn()
  const slow = deferred<CaptureObservationDto | null>()
  const view = renderGaining(
    (shown) => (
      <CompanyEditor
        batch={shown}
        role="supplier"
        pk="12"
        save={save}
        disabled={false}
        report={report}
      />
    ),
    { batch: without(readBatch, partB), inventree: [mouser], read: () => slow.promise },
  )

  // Part B is bought as Yageo again.
  const joins = () => view.change((now) => ({ ...now, parts: readBatch.parts }))

  return { ...view, save, report, slow, joins }
}

const joined = () => screen.queryByRole('group', { name: /^Parts using this supplier changed/ })

test('a supplier found in InvenTree is read into the batch, then replaces this one', async () => {
  const { user, save, report, slow } = searching()
  await user.type(picker('Use another supplier'), 'mous')
  await screen.findByRole('option', { name: 'Mouser (#700)' })
  expect(listedOptions()).toEqual(['Mouser (#700)'])
  await user.click(screen.getByRole('option', { name: 'Mouser (#700)' }))
  expect(saveButton()).toBeDisabled()
  expect(report).toHaveBeenLastCalledWith(true)
  await act(async () => slow.resolve(observationOf(mouser, readBatch)))
  expect(pickerText('Use another supplier')).toBe('Mouser (#700)')
  await user.click(saveButton())
  expect(save.mock.calls[0]?.[0]).toMatchObject({
    operation: {
      op: 'map_to_existing',
      reference: { observation_id: readId('700'), pk: '700' },
      base_parts: [partA],
    },
  })
})

test('the supplier being replaced isn’t offered from InvenTree either', async () => {
  const { user } = renderGaining(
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
    { batch: readBatch, inventree: [supplier('12', 'Yageo', true), mouser] },
  )
  await user.click(picker('Use another supplier'))
  await screen.findByRole('option', { name: 'Mouser (#700)' })
  expect(listedOptions()).toEqual(['Not chosen', 'DigiKey (#602)', 'Mouser (#700)'])
})

test('a Part that joins while the choice is read is changed only once kept', async () => {
  const { user, save, slow, joins } = searching()
  await searchAndPick(user, 'Use another supplier', 'mous', 'Mouser (#700)')
  joins()
  await act(async () => slow.resolve(observationOf(mouser, readBatch)))
  expect(joined()).toHaveTextContent('now also used by Ceramic capacitor')
  expect(saveButton()).toBeDisabled()
  await user.click(screen.getByRole('button', { name: 'Keep mine' }))
  await user.click(saveButton())
  expect(save.mock.calls[0]?.[0]).toMatchObject({ operation: { base_parts: [partA, partB] } })
})

test('a read that fails asks nothing, and the next pick is over the Parts shown by then', async () => {
  const { user, save, report, slow, joins } = searching()
  await searchAndPick(user, 'Use another supplier', 'mous', 'Mouser (#700)')
  joins()
  await act(async () => slow.resolve(null))
  expect(joined()).toBeNull()
  expect(report).toHaveBeenLastCalledWith(false)
  await pickOption(user, 'Use another supplier', 'DigiKey (#602)')
  expect(joined()).toBeNull()
  await user.click(saveButton())
  expect(save.mock.calls[0]?.[0]).toMatchObject({ operation: { base_parts: [partA, partB] } })
})
