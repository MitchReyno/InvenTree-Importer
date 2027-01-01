import { createRef, type ComponentProps } from 'react'
import { render, screen } from '@testing-library/react'
import Select from 'react-select'
import { expect, test, vi } from 'vitest'
import { DescribedInput, type PickerSelectProps } from './DescribedInput'

const show = (extra: PickerSelectProps = {}, props: ComponentProps<typeof Select> = {}) =>
  render(
    <>
      <p id="status">Two shelves are full.</p>
      <Select aria-label="Shelf" components={{ Input: DescribedInput }} {...extra} {...props} />
    </>,
  )

const field = () => screen.getByRole('combobox', { name: 'Shelf' })

test('the picker’s status joins the field’s own description', () => {
  show({ statusId: 'status' }, { placeholder: 'Choose a shelf…' })
  expect(field()).toHaveAccessibleDescription(/Choose a shelf….*Two shelves are full\.$/)
})

test('with no status the field keeps its own', () => {
  show({}, { placeholder: 'Choose a shelf…' })
  expect(field()).toHaveAccessibleDescription('Choose a shelf…')
})

test('required is announced without stopping a form’s submit', () => {
  const { container } = show({ announceRequired: true })
  expect(field()).toHaveAttribute('aria-required', 'true')
  expect(container.querySelector('input[required]')).toBeNull()
})

test.each(['object', 'function'])('the caller’s %s ref gets the field', (kind) => {
  const object = createRef<HTMLInputElement>()
  const callback = vi.fn()
  show({ searchRef: kind === 'object' ? object : callback })
  expect(kind === 'object' ? object.current : callback.mock.lastCall?.[0]).toBe(field())
})
