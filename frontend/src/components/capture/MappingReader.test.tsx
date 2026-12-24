import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureObserve } from '#/capture/types'
import { render } from '#/test/render'
import { MappingReader } from './MappingReader'

test('the record asked for is the type and number given', async () => {
  const observe = vi.fn<CaptureObserve>()
  render(<MappingReader observe={observe} />)
  const type = screen.getByRole('combobox', { name: 'Read existing mapping type' })
  expect(type).toHaveValue('category')
  expect([...type.children].map((option) => (option as HTMLOptionElement).value)).toEqual([
    'category',
    'parameter_template',
    'category_parameter',
    'company',
  ])

  await userEvent.selectOptions(type, 'Company')
  await userEvent.type(screen.getByRole('textbox', { name: 'Mapping record ID' }), '12')
  await userEvent.click(screen.getByRole('button', { name: 'Read mapped record' }))
  expect(observe.mock.calls).toEqual([['company', '12']])
})
