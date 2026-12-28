import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { BulkBar } from './BulkBar'

type Props = Parameters<typeof BulkBar>[0]

function show(props: Partial<Props> = {}) {
  const [onApply, onClear] = [vi.fn(), vi.fn()]
  render(<BulkBar count={12} onApply={onApply} onClear={onClear} {...props} />)

  return { onApply, onClear }
}

test('one field’s value is applied to every selected row', async () => {
  const { onApply, onClear } = show({ field: 'Packaging', value: 'Re' })
  expect(screen.getByRole('region', { name: 'Bulk edit' })).toHaveTextContent('12 selected')
  expect(screen.queryByRole('combobox')).toBeNull()
  await userEvent.type(screen.getByRole('textbox', { name: 'Packaging' }), 'el')
  await userEvent.click(screen.getByRole('button', { name: 'Apply to 12' }))

  expect(onApply.mock.calls).toEqual([['Reel', 'Packaging']])
  expect(onClear).not.toHaveBeenCalled()
})

test('several fields are chosen between', async () => {
  const { onApply } = show({ field: ['Packaging', 'Condition'] })
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Field' }), 'Condition')
  await userEvent.type(screen.getByRole('textbox', { name: 'Condition' }), 'New')
  await userEvent.click(screen.getByRole('button', { name: /^Apply/ }))
  expect(onApply.mock.calls).toEqual([['New', 'Condition']])
})

test.each<[string, Partial<Props>]>([
  ['no field', {}],
  ['nothing to apply it with', { field: 'Packaging', onApply: undefined }],
])('with %s it only carries the selection’s actions', async (_name, props) => {
  const { onClear } = show({ ...props, extraActions: <button>Merge</button> })
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.getAllByRole('button')).toHaveLength(2)
  await userEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
  expect(onClear).toHaveBeenCalledTimes(1)
})
