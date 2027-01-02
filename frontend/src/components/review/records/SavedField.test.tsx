import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { partName } from '#/edits/part-text'
import { drawLive } from '#/test/live-batch'
import { partA } from '#/test/records-stage'
import { SavedField } from './SavedField'

const name = partName(partA)

function show() {
  let given = 'Carbon film resistor'
  return drawLive((batch) => {
    given = name.read(batch) ?? given
    return (
      <SavedField
        definition={name}
        shown={given}
        of={given}
        disabled={false}
        report={vi.fn()}
        valid={(value) => value !== ''}
      >
        {({ text, disabled, onText, onLeave }) => (
          <input
            aria-label="Name"
            value={text}
            disabled={disabled}
            onChange={(event) => onText(event.target.value)}
            onBlur={onLeave}
          />
        )}
      </SavedField>
    )
  })
}

const box = () => screen.getByLabelText('Name')

const button = (label: string) => screen.queryByRole('button', { name: label })

test('a value that can’t be saved as it is waits', async () => {
  show()
  await userEvent.clear(box())
  expect(button('Save name')).toBeDisabled()
  await userEvent.type(box(), 'Film')
  expect(button('Save name')).toBeEnabled()
})

test('an unanswered save asks for the same again, and nothing else can be chosen first', async () => {
  const page = show()
  page.lose('lost unsaved')
  await userEvent.type(box(), ' 1%')
  await userEvent.click(button('Save name')!)
  expect(screen.getByRole('status')).toHaveTextContent('Not known whether the name was saved.')
  page.savedElsewhere(name, 'Theirs')
  expect(button('Keep mine')).toBeDisabled()
  expect(button('Use the saved one')).toBeDisabled()
  await userEvent.click(button('Try again')!)
  expect(screen.queryByRole('status')).toBeNull()
  expect(button('Keep mine')).toBeEnabled()
  expect(name.read(page.server.read())).toBe('Theirs')
})

test('a saved reply that was lost is found by the next read', async () => {
  const page = show()
  page.lose()
  await userEvent.type(box(), ' 1%')
  await userEvent.click(button('Save name')!)
  expect(button('Try again')).toBeEnabled()
  page.read()
  expect(button('Try again')).toBeNull()
  expect(box()).toHaveValue('Carbon film resistor 1%')
})

test('a Part with nothing to save a value on keeps what was typed, turned off', async () => {
  const page = show()
  await userEvent.type(box(), ' 1%')
  page.server.takePart()
  page.read()
  expect(box()).toBeDisabled()
  expect(box()).toHaveValue('Carbon film resistor 1%')
  expect(button('Save name')).toBeDisabled()
})

test('what is typed after another window had the focus joins on to what was typed', async () => {
  show()
  await userEvent.type(box(), ' ')
  // A browser sends this when its window loses the focus. The field stays the active one.
  fireEvent.blur(box())
  await userEvent.keyboard('1%')
  expect(box()).toHaveValue('Carbon film resistor 1%')
  await userEvent.type(box(), ' ')
  await userEvent.tab()
  expect(box()).toHaveValue('Carbon film resistor 1%')
})
