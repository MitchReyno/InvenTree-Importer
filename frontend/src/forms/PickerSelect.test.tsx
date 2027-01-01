import { useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, onTestFinished, test, vi } from 'vitest'
import { picker } from '#/test/picker'
import { SearchablePicker } from './SearchablePicker'

type Shelf = { id: string }

// New objects each time, as a picker that searches builds its options again on each answer.
const shelves = (ids: string) => [...ids].map((id): Shelf => ({ id }))

/** A picker of one-letter shelves, whose list `answer` replaces while it is in use. Those in `group` come second, under a heading. */
function show(first: string, chosen?: string, group?: string) {
  const onChange = vi.fn<(id: string) => void>()

  let answer: (ids: string) => void = () => {}

  function Picker() {
    const [options, setOptions] = useState(() => shelves(first))
    const [typed, setTyped] = useState('')
    answer = (ids) => setOptions(shelves(ids))
    return (
      <SearchablePicker<Shelf>
        label="Shelf"
        options={
          group
            ? [
                { label: 'InvenTree', options: options.filter(({ id }) => !group.includes(id)) },
                { label: 'Batch', options: options.filter(({ id }) => group.includes(id)) },
              ]
            : options
        }
        value={options.find(({ id }) => id === chosen) ?? null}
        inputValue={typed}
        onInputChange={setTyped}
        onChange={({ id }) => onChange(id)}
        getOptionLabel={({ id }) => id}
        getOptionValue={({ id }) => id}
        noOptionsMessage={() => 'No shelves'}
        placeholder="Choose"
      />
    )
  }

  render(<Picker />)
  return {
    user: userEvent.setup(),
    onChange,
    answer: (ids: string) => act(() => answer(ids)),
  }
}

/** The highlighted option, as the search field gives it to assistive technology. */
function highlighted() {
  const id = picker('Shelf').getAttribute('aria-activedescendant')
  return id ? document.getElementById(id)?.textContent : null
}

test('the option the arrow keys reached stays highlighted when the list is built again', async () => {
  const { user, onChange, answer } = show('abc')
  await user.type(picker('Shelf'), 's{ArrowDown}{ArrowDown}')
  answer('xaybzc')
  expect(highlighted()).toBe('c')
  await user.keyboard('{ArrowUp}')
  expect(highlighted()).toBe('z')
  await user.keyboard('{Enter}')
  expect(onChange.mock.calls).toEqual([['z']])
})

test('arrow keys that choose among an input method’s suggestions leave the highlight alone', async () => {
  const { user, answer } = show('abc')
  await user.type(picker('Shelf'), 's')
  fireEvent.compositionStart(picker('Shelf'))
  fireEvent.keyDown(picker('Shelf'), { key: 'ArrowDown', isComposing: true })
  expect(highlighted()).toBe('a')
  answer('xabc')
  expect(highlighted()).toBe('x')
  fireEvent.compositionEnd(picker('Shelf'))
  await user.keyboard('{ArrowDown}')
  expect(highlighted()).toBe('a')
})

test('a key for an input method’s suggestions doesn’t open the list', async () => {
  const { user } = show('abc')
  await user.click(picker('Shelf'))
  await user.keyboard('{Escape}')
  fireEvent.compositionStart(picker('Shelf'))
  fireEvent.keyDown(picker('Shelf'), { key: 'ArrowUp', isComposing: true })
  expect(screen.queryByRole('option')).toBeNull()
  fireEvent.compositionEnd(picker('Shelf'))
  await user.keyboard('{ArrowUp}')
  expect(highlighted()).toBe('c')
})

test('Escape while text is composed still closes the list and goes no further', async () => {
  const { user } = show('abc')
  await user.type(picker('Shelf'), 's')
  fireEvent.compositionStart(picker('Shelf'))
  const unhandled = fireEvent.keyDown(picker('Shelf'), { key: 'Escape', isComposing: true })
  expect(unhandled).toBe(false)
  expect(screen.queryByRole('option')).toBeNull()
})

test('a first option the keys came back to stays highlighted below a new one', async () => {
  const { user, answer } = show('abc')
  await user.type(picker('Shelf'), 's{ArrowDown}{ArrowUp}')
  answer('xabc')
  expect(highlighted()).toBe('a')
})

test('a first option nobody moved to gives way to the new first', async () => {
  const { user, onChange, answer } = show('abc')
  await user.type(picker('Shelf'), 's')
  answer('xabc')
  expect(highlighted()).toBe('x')
  await user.keyboard('{Enter}')
  expect(onChange.mock.calls).toEqual([['x']])
})

test('the option the pointer reached stays highlighted too', async () => {
  const { user, answer } = show('abc')
  await user.click(picker('Shelf'))
  await user.hover(screen.getByRole('option', { name: 'b' }))
  answer('xabc')
  expect(highlighted()).toBe('b')
})

test('a row that moves under a resting pointer isn’t a move to it', async () => {
  const { user, onChange, answer } = show('abc')
  await user.click(picker('Shelf'))
  await user.hover(screen.getByRole('option', { name: 'b' }))
  answer('xabc')
  // A browser sends this for the row now under the pointer, with no mousemove.
  fireEvent.mouseOver(screen.getByRole('option', { name: 'a' }))
  expect(highlighted()).toBe('b')
  await user.keyboard('{Enter}')
  expect(onChange.mock.calls).toEqual([['b']])
})

test.each(['an answer', 'a key'])(
  'one small move of the pointer after %s counts',
  async (after) => {
    const { user, onChange, answer } = show('abc')
    await user.type(picker('Shelf'), 's{ArrowDown}')
    if (after === 'an answer') {
      await user.hover(screen.getByRole('option', { name: 'b' }))
      answer('abcd')
    }
    fireEvent.mouseMove(screen.getByRole('option', { name: 'c' }))
    expect(highlighted()).toBe('c')
    await user.keyboard('{Enter}')
    expect(onChange.mock.calls).toEqual([['c']])
  },
)

test('a row the wheel brings under the pointer takes the highlight, and one a key does not', async () => {
  const { user } = show('abc')
  await user.type(picker('Shelf'), 's{ArrowDown}')
  const row = screen.getByRole('option', { name: 'c' })
  fireEvent.mouseOver(row)
  expect(highlighted()).toBe('b')
  fireEvent.wheel(row)
  fireEvent.mouseOver(row)
  expect(highlighted()).toBe('c')
})

test('the reached option is scrolled to when a group above it grows', async () => {
  const { user, answer } = show('abc', undefined, 'bc')
  await user.type(picker('Shelf'), 's{ArrowDown}{ArrowDown}')
  const list = screen.getByRole('listbox')
  // The row is drawn below the part of the list in view.
  onTestFinished(() => void vi.restoreAllMocks())
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return new DOMRect(0, this.getAttribute('role') === 'option' ? 900 : 0, 100, 20)
  })
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockReturnValue(900)
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(2000)
  answer('axyzbc')
  expect(highlighted()).toBe('c')
  expect(list.scrollTop).toBe(900)
})

test('typing scrolls back to the first option', async () => {
  const { user } = show('abc')
  await user.type(picker('Shelf'), 's{ArrowDown}{ArrowDown}')
  const list = screen.getByRole('listbox')
  list.scrollTop = 40
  await user.keyboard('{ArrowUp}')
  expect(list.scrollTop).toBe(40)
  await user.keyboard('t')
  expect(list.scrollTop).toBe(0)
})

test('typing again starts from the first option', async () => {
  const { user, answer } = show('abc')
  await user.type(picker('Shelf'), 's{ArrowDown}t')
  answer('bac')
  answer('xbac')
  expect(highlighted()).toBe('x')
})

test('a menu opened on the chosen option stays there', async () => {
  const { user, answer } = show('abc', 'b')
  await user.click(picker('Shelf'))
  answer('xabc')
  expect(highlighted()).toBe('b')
})

test('Enter picks nothing once the option reached is gone, until the keys move again', async () => {
  const { user, onChange, answer } = show('abc')
  await user.type(picker('Shelf'), 's{ArrowDown}')
  answer('ac')
  expect(highlighted()).toBeNull()
  await user.keyboard('{Enter}')
  expect(onChange).not.toHaveBeenCalled()
  answer('acb')
  expect(highlighted()).toBe('b')
  answer('ac')
  await user.keyboard('{ArrowDown}{Enter}')
  expect(onChange.mock.calls).toEqual([['a']])
})

test('a menu opened again starts from the first option', async () => {
  const { user, answer } = show('abc')
  await user.click(picker('Shelf'))
  await user.keyboard('{ArrowDown}{Escape}{ArrowDown}')
  answer('xabc')
  expect(highlighted()).toBe('x')
})

test('a menu opened upwards stays on the last option', async () => {
  const { user, answer } = show('abc')
  await user.type(picker('Shelf'), '{Escape}{ArrowUp}')
  answer('abcx')
  expect(highlighted()).toBe('c')
})
