import { createRef, useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { SearchablePicker, type SearchablePickerProps } from './SearchablePicker'

type Shelf = { id: string; name: string; full?: boolean }

const shelves: Shelf[] = [
  { id: '1', name: 'Shelf 1' },
  { id: '2', name: 'Shelf 2', full: true },
  { id: '3', name: 'Shelf 3' },
]

function show(props: Partial<SearchablePickerProps<Shelf>> = {}) {
  const onChange = vi.fn()
  const onInputChange = vi.fn()
  const submit = vi.fn()
  const formChange = vi.fn()

  function Picker() {
    const [typed, setTyped] = useState('')
    return (
      <form
        onChange={formChange}
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <SearchablePicker<Shelf>
          label="Shelf"
          options={shelves}
          value={null}
          inputValue={typed}
          onInputChange={(next) => {
            onInputChange(next)
            setTyped(next)
          }}
          onChange={onChange}
          getOptionLabel={(shelf) => shelf.name}
          getOptionValue={(shelf) => shelf.id}
          isOptionDisabled={(shelf) => shelf.full === true}
          noOptionsMessage={() => 'No shelves.'}
          placeholder="Choose a shelf…"
          {...props}
        />
        <button type="submit">Save</button>
      </form>
    )
  }

  render(<Picker />)

  return { onChange, onInputChange, submit, formChange }
}

const field = () => screen.getByRole('combobox', { name: 'Shelf' })

const options = () => screen.queryAllByRole('option').map((option) => option.textContent)

test('the caller’s list is shown as given, whatever is typed', async () => {
  const { onInputChange, formChange } = show()
  await userEvent.type(field(), 'zz')
  expect(onInputChange.mock.calls).toEqual([['z'], ['zz']])
  expect(options()).toEqual(['Shelf 1', 'Shelf 2', 'Shelf 3'])
  // Search text isn't a form value.
  expect(formChange).not.toHaveBeenCalled()
})

test('picking one clears the search and closes the menu', async () => {
  const { onChange, onInputChange } = show()
  await userEvent.type(field(), 'S')
  await userEvent.click(screen.getByRole('option', { name: 'Shelf 3' }))
  expect(onChange.mock.calls).toEqual([[shelves[2]]])
  expect(onInputChange).toHaveBeenLastCalledWith('')
  expect(options()).toEqual([])
})

test('leaving the field clears the search and picks nothing', async () => {
  const { onChange } = show()
  await userEvent.type(field(), 'S')
  await userEvent.tab()
  expect(field()).toHaveValue('')
  expect(field()).not.toHaveFocus()
  expect(onChange).not.toHaveBeenCalled()
})

test('one that is disabled can’t be picked', async () => {
  const { onChange } = show()
  await userEvent.click(field())
  await userEvent.click(screen.getByRole('option', { name: 'Shelf 2' }))
  expect(onChange).not.toHaveBeenCalled()
})

test('Enter in a menu with nothing to pick doesn’t submit the form', async () => {
  const { submit } = show({ options: [] })
  await userEvent.click(field())
  expect(screen.getAllByText('No shelves.').length).toBeGreaterThan(0)
  await userEvent.keyboard('{Enter}')
  expect(submit).not.toHaveBeenCalled()
  await userEvent.keyboard('{Escape}{Enter}')
  expect(submit).toHaveBeenCalledOnce()
})

test('an option that acts in the menu leaves it open, and the search as typed', async () => {
  const onMenuClose = vi.fn()
  const { onChange } = show({ keepsMenuOpen: (shelf) => shelf.id === '1', onMenuClose })
  await userEvent.type(field(), 'S')
  await userEvent.click(screen.getByRole('option', { name: 'Shelf 1' }))
  expect(onChange).toHaveBeenLastCalledWith(shelves[0])
  expect(options()).toHaveLength(3)
  expect(field()).toHaveValue('S')

  await userEvent.click(screen.getByRole('option', { name: 'Shelf 3' }))
  expect(onChange).toHaveBeenLastCalledWith(shelves[2])
  expect(options()).toEqual([])
  expect(field()).toHaveValue('')
})

test('its status and state are announced on the field', () => {
  const inputRef = createRef<HTMLInputElement>()
  show({ status: 'Choose a shelf first.', required: true, invalid: true, inputRef })
  expect(field()).toHaveAccessibleDescription(/Choose a shelf first\./)
  expect(field()).toHaveAttribute('aria-required', 'true')
  expect(field()).toBeInvalid()
  expect(inputRef.current).toBe(field())
})

test('without them it claims neither', () => {
  show()
  expect(field()).not.toHaveAttribute('aria-required')
  expect(field()).toBeValid()
})

test('a picker turned off can’t be opened', () => {
  show({ disabled: true })
  expect(field()).toBeDisabled()
})

test('a hidden label still names it', () => {
  show({ labelHidden: true, compact: true })
  expect(field()).toBeInTheDocument()
})

test('a menu in its own layer is drawn over the page', async () => {
  show({ menuInLayer: true })
  await userEvent.click(field())
  expect(screen.getByRole('listbox').closest('form')).toBeNull()
})

test('an option drawn another way is still named by its label', async () => {
  const drawn = (shelf: Shelf, context: string) => <b>{`${context}: ${shelf.id}`}</b>

  show({ value: shelves[0], formatOptionLabel: drawn })
  expect(screen.getByText('value: 1')).toBeVisible()
  await userEvent.click(field())
  expect(screen.getByText('menu: 3')).toBeVisible()
  expect(screen.getAllByRole('option')).toHaveLength(3)
})
