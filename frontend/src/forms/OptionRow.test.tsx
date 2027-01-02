import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { OptionRow } from './OptionRow'

const options = [
  { id: 'smd', title: 'SMD', detail: 'Surface mount' },
  { id: 'tht', title: 'Through-hole' },
]

test('the way out is offered last, and a choice is reported by its ID', async () => {
  const onChange = vi.fn()
  render(
    <OptionRow
      name="mount"
      legend="Mounting"
      options={options}
      escape={{ id: 'other', title: 'Something else' }}
      value="smd"
      onChange={onChange}
    />,
  )
  expect(screen.getByRole('radiogroup', { name: 'Mounting' })).toBeVisible()
  const radios = screen.getAllByRole<HTMLInputElement>('radio')
  expect(radios.map((radio) => [radio.value, radio.checked])).toEqual([
    ['smd', true],
    ['tht', false],
    ['other', false],
  ])
  expect(radios[0].closest('label')).toHaveTextContent('SMDSurface mount')

  await userEvent.click(screen.getByRole('radio', { name: 'Something else' }))
  expect(onChange.mock.calls).toEqual([['other']])
})

test('inside a labelled fieldset it is no group of its own', () => {
  render(<OptionRow name="mount" options={options} value={undefined} onChange={vi.fn()} />)
  expect(screen.queryByRole('radiogroup')).toBeNull()
  expect(screen.getAllByRole('radio')).toHaveLength(2)
})

test('the way out can hold a field of its own', () => {
  render(
    <OptionRow
      name="count"
      options={options}
      escape={{ id: 'other', title: 'Another', field: <input aria-label="Another number" /> }}
      value="other"
      onChange={vi.fn()}
    />,
  )

  expect(screen.getByRole('textbox', { name: 'Another number' })).toBeVisible()
})
