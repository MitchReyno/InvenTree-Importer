import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { EffortSelect } from './EffortSelect'

const options = [
  { value: '', label: 'Default' },
  { value: 'high', label: 'High' },
]

test('an effort is chosen, or put back on Default by leaving it out', async () => {
  const onChange = vi.fn()
  render(
    <EffortSelect label="Research effort" options={options} value="high" onChange={onChange} />,
  )
  const select = screen.getByRole('combobox', { name: 'Research effort' })
  expect(select).toHaveValue('high')
  await userEvent.selectOptions(select, 'Default')
  await userEvent.selectOptions(select, 'High')

  expect(onChange.mock.calls).toEqual([[undefined], ['high']])
})

test.each([
  ['that only shows what applies', { onChange: null }],
  ['turned off', { onChange: vi.fn(), disabled: true }],
])('a select %s can’t be changed', (_name, props) => {
  render(<EffortSelect label="Research effort" options={options} value={undefined} {...props} />)
  expect(screen.getByRole('combobox')).toBeDisabled()
  expect(screen.getByRole('combobox')).toHaveValue('')
})
