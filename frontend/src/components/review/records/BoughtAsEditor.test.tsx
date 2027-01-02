import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import type { BoughtAsRead } from '#/records/bought-as'
import { LOT_1, partBatch } from '#/test/existing-part'
import { pickOption } from '#/test/picker'
import { render } from '#/test/render'
import { BoughtAsEditor } from './BoughtAsEditor'

const READ: BoughtAsRead = {
  state: 'read',
  supplier_name: 'Mouser',
  basis: { part: { pk: '144' }, supplier: { pk: '72' }, numbers: ['X-1'] },
  options: [
    {
      choice: { pk: '1' },
      number: 'M-CT',
      pack_size: '1',
      placeholder: false,
      from_other_lot: false,
    },
    {
      choice: { pk: '2' },
      number: 'M-ND',
      pack_size: '2500',
      placeholder: false,
      from_other_lot: false,
    },
  ],
  outcome: 'unclear',
  found: null,
  chosen: null,
}
const REEL = 'M-ND · packs of 2500'

function show(fields: Partial<BoughtAsRead> = {}, ready = true) {
  const save = vi.fn(async () => true as const)
  const report = vi.fn()

  const editor = (now: Partial<BoughtAsRead>) => (
    <BoughtAsEditor
      batch={partBatch}
      lotId={LOT_1}
      read={{ ...READ, ...now }}
      latest={{ ...READ, ...now }}
      ready={ready}
      save={save}
      disabled={false}
      report={report}
    />
  )

  const { rerender } = render(editor(fields))
  return { save, report, reads: (now: Partial<BoughtAsRead>) => rerender(editor(now)) }
}

const saveButton = () => screen.getByRole('button', { name: 'Save what it was bought as' })

const pick = (option: string) => pickOption(userEvent.setup(), 'This lot was bought as', option)

describe('BoughtAsEditor', () => {
  test('one is chosen for the lot, and saved with what it was chosen for', async () => {
    const { save, report } = show()
    expect(saveButton()).toBeDisabled()
    await pick(REEL)
    expect(report).toHaveBeenLastCalledWith(true)
    await userEvent.click(saveButton())
    expect(save).toHaveBeenCalledExactlyOnceWith({
      kind: 'choose_bought_as',
      lot_id: LOT_1,
      basis: READ.basis,
      choice: { pk: '2' },
      base: null,
    })
  })

  test('a lot can be said to have no number', async () => {
    const { save } = show()
    await pick('This lot has no number')
    await userEvent.click(saveButton())
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ choice: { no_number: true } }),
    )
  })

  test('a choice can be taken back, over the one that was shown', async () => {
    const chosen = { pk: '2' }
    const { save } = show({ outcome: 'found', found: chosen, chosen })
    await pick('Not chosen')
    await userEvent.click(saveButton())
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ choice: null, base: chosen }),
    )
  })

  test('a choice made elsewhere since is shown before this one is saved over it', async () => {
    const { save, reads } = show()
    await pick(REEL)
    reads({ outcome: 'found', found: { pk: '1' }, chosen: { pk: '1' } })
    expect(screen.getByText(/now M-CT · single pieces\./)).toBeVisible()
    expect(saveButton()).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }))
    await userEvent.click(saveButton())
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ choice: { pk: '2' }, base: { pk: '1' } }),
    )
  })

  test('nothing is saved over a read that isn’t current', async () => {
    const stale = show({}, false)
    await pick(REEL)
    expect(saveButton()).toBeDisabled()
    expect(stale.save).not.toHaveBeenCalled()
  })

  test('a part taken out of InvenTree while it was picked can’t be saved', async () => {
    const { reads } = show()
    await pick(REEL)
    reads({ options: READ.options.slice(0, 1) })
    expect(saveButton()).toBeDisabled()
  })

  test('a choice made by number still shows once a round has made that supplier part', async () => {
    const chosen = { number: 'M-ND' }
    const { save } = show({ outcome: 'found', found: { pk: '2' }, chosen })
    expect(screen.getByText(REEL)).toBeVisible()
    await pick('M-CT · single pieces')
    await userEvent.click(saveButton())
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ choice: { pk: '1' }, base: chosen }),
    )
  })
})
