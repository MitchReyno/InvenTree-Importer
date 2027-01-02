import { useState } from 'react'
import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureLotContextDto } from '@invimport/contracts'
import { listedOptions, picker, pickerText, pickOption } from '#/test/picker'
import { batch, context, ref } from '#/test/records-stage'
import { readId, renderGaining, supplier } from '#/test/inventree-picks'
import { render } from '#/test/render'
import { CaptureContextFields } from './CaptureContextFields'

const unset: CaptureLotContextDto = {
  supplier: { mode: 'unset' },
  purchase_date: { mode: 'unset' },
  tags: { mode: 'unset' },
}

function show() {
  const onChange = vi.fn()
  const observe = vi.fn(async () => null)

  function Fields() {
    const [value, setValue] = useState(unset)
    return (
      <CaptureContextFields
        value={value}
        batch={batch}
        observe={observe}
        onReading={vi.fn()}
        onChange={(next) => {
          onChange(next)
          setValue(next)
        }}
      />
    )
  }

  render(<Fields />)

  return { onChange, observe }
}

const mode = (name: string) => screen.getByRole('combobox', { name })

const modes = (name: string) =>
  within(mode(name))
    .getAllByRole('option')
    .map((option) => option.textContent)

test('a supplier the batch has read is chosen by its record', async () => {
  const user = userEvent.setup()
  const { onChange } = show()
  await user.click(picker('Supplier selection'))
  // Vishay makes parts but doesn't supply them.
  expect(listedOptions().slice(4)).toEqual(['Yageo (#12)', 'DigiKey (#602)'])
  await user.keyboard('{Escape}')
  await pickOption(user, 'Supplier selection', /^DigiKey/)
  expect(onChange).toHaveBeenLastCalledWith({
    ...unset,
    supplier: { mode: 'set', value: { ...ref(911, 'company'), target_context_id: context } },
  })
  expect(pickerText('Supplier selection')).toContain('DigiKey')
  await pickOption(user, 'Supplier selection', 'Explicitly unknown')
  expect(onChange).toHaveBeenLastCalledWith({ ...unset, supplier: { mode: 'unknown' } })
})

test('another supplier is read by its ID', async () => {
  const { observe } = show()
  await userEvent.type(screen.getByRole('textbox', { name: 'Supplier record ID' }), '77')
  await userEvent.click(screen.getByRole('button', { name: 'Read supplier' }))
  expect(observe.mock.calls).toEqual([['company', '77']])
})

test('a lot can follow the batch default', () => {
  show()
  expect(modes('Purchase date mode')[0]).toBe('Use batch default')
  expect(modes('Capture tags mode')[0]).toBe('Use batch default')
})

test('a purchase date is asked for once one is to be set', async () => {
  const { onChange } = show()
  expect(screen.queryByLabelText('Purchase date')).toBeNull()
  await userEvent.selectOptions(mode('Purchase date mode'), 'Human calendar date')
  fireEvent.change(screen.getByLabelText('Purchase date'), { target: { value: '2026-11-02' } })
  expect(onChange).toHaveBeenLastCalledWith({
    ...unset,
    purchase_date: { mode: 'set', value: '2026-11-02' },
  })
  await userEvent.selectOptions(mode('Purchase date mode'), 'Explicitly clear')
  expect(onChange).toHaveBeenLastCalledWith({ ...unset, purchase_date: { mode: 'clear' } })
  expect(screen.queryByLabelText('Purchase date')).toBeNull()
})

test('tags are typed one to a line', async () => {
  const { onChange } = show()
  await userEvent.selectOptions(mode('Capture tags mode'), 'Human tags')
  expect(onChange).toHaveBeenLastCalledWith({ ...unset, tags: { mode: 'set', value: [] } })
  await userEvent.type(screen.getByRole('textbox', { name: /^Capture tags/ }), 'smd{Enter}reel')
  expect(onChange).toHaveBeenLastCalledWith({
    ...unset,
    tags: { mode: 'set', value: ['smd', 'reel'] },
  })
  await userEvent.selectOptions(mode('Capture tags mode'), 'Explicitly unknown')
  expect(onChange).toHaveBeenLastCalledWith({ ...unset, tags: { mode: 'unknown' } })
  expect(screen.queryByRole('textbox', { name: /^Capture tags/ })).toBeNull()
})

test('a supplier is found in InvenTree, and the rest of the lot’s context stays', async () => {
  const onChange = vi.fn()
  const value: CaptureLotContextDto = { ...unset, tags: { mode: 'set', value: ['bench'] } }
  const { user } = renderGaining(
    (shown) => (
      <CaptureContextFields
        value={value}
        batch={shown}
        observe={vi.fn()}
        onReading={vi.fn()}
        onChange={onChange}
      />
    ),
    { batch, inventree: [supplier('700', 'Mouser')] },
  )
  await pickOption(user, 'Supplier selection', 'Mouser (#700)')
  expect(onChange.mock.calls).toEqual([
    [
      {
        ...value,
        supplier: {
          mode: 'set',
          value: {
            observation_id: readId('700'),
            target_context_id: context,
            model: 'company',
            pk: '700',
          },
        },
      },
    ],
  ])
})
