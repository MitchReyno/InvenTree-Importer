import { IntakeRequestError } from '@invimport/contracts/client'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { expect, test, vi } from 'vitest'
import { InstructionField } from './InstructionField'

type Instruct = NonNullable<ComponentProps<typeof InstructionField>['instruct']>

function renderField(text: string | undefined, instruct: Instruct = vi.fn(async () => undefined)) {
  const onDirtyChange = vi.fn()
  const props = { revision: '3', instruct, onDirtyChange }
  const view = render(<InstructionField {...props} text={text} />)

  const field = () => screen.getByLabelText('Instructions for the whole batch')

  return { ...view, props, onDirtyChange, instruct, field }
}

test('the instructions box is marked as an agent touchpoint', () => {
  renderField('Keep packets apart.')

  expect(screen.getByText('Instructions for the whole batch').closest('label')).toContainElement(
    document.querySelector('[data-ai-mark]') as HTMLElement,
  )
})

test('saved instructions that arrive after mount are shown', () => {
  const { field, props, rerender } = renderField(undefined)
  expect(screen.queryByText(/Reading the saved instructions/)).not.toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('Loading')
  rerender(<InstructionField {...props} text="Keep packets apart." />)
  expect(field()).toHaveValue('Keep packets apart.')
})

test('a newer saved version is not taken while the operator is editing, but is after Discard', async () => {
  const user = userEvent.setup()
  const { field, props, rerender, onDirtyChange } = renderField('One')
  await user.type(field(), ' two')
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  rerender(<InstructionField {...props} text="Changed elsewhere" />)
  expect(field()).toHaveValue('One two')
  await user.click(screen.getByRole('button', { name: 'Discard changes' }))
  expect(field()).toHaveValue('Changed elsewhere')
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
})

test('a confirmed save sends the draft and then follows the saved text again', async () => {
  const user = userEvent.setup()
  const { field, props, rerender, instruct, onDirtyChange } = renderField('One')
  await user.type(field(), ' two')
  rerender(<InstructionField {...props} text="One" />)
  await user.click(screen.getByRole('button', { name: 'Save instructions' }))
  expect(instruct).toHaveBeenCalledWith({ text: 'One two', base: 'One' }, '3', expect.any(String))
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  rerender(<InstructionField {...props} text="One two" />)
  expect(field()).toHaveValue('One two')
  rerender(<InstructionField {...props} text="Later" />)
  expect(field()).toHaveValue('Later')
})

test('a draft names the text it was typed over, and says when that is no longer saved', async () => {
  const user = userEvent.setup()
  const { field, props, rerender, instruct } = renderField(
    'One',
    vi.fn(async () => Promise.reject(new IntakeRequestError(412, 'instructions_changed'))),
  )
  await user.type(field(), ' two')
  rerender(<InstructionField {...props} text="Theirs" />)
  await user.type(field(), '!')
  await user.click(screen.getByRole('button', { name: 'Save instructions' }))
  expect(instruct).toHaveBeenCalledWith({ text: 'One two!', base: 'One' }, '3', expect.any(String))
  expect(await screen.findByRole('alert')).toHaveTextContent('The batch changed since')
  await user.click(screen.getByRole('button', { name: 'Discard changes' }))
  await user.type(field(), '?')
  await user.click(screen.getByRole('button', { name: 'Save instructions' }))
  expect(instruct).toHaveBeenLastCalledWith(
    { text: 'Theirs?', base: 'Theirs' },
    '3',
    expect.any(String),
  )
})

test('a save that fails, and fails again, keeps the draft and the guard', async () => {
  const user = userEvent.setup()
  const { field, instruct, onDirtyChange } = renderField(
    'One',
    vi.fn(async () => Promise.reject(new Error('down'))),
  )
  await user.type(field(), ' two')
  for (const attempt of [1, 2]) {
    await user.click(screen.getByRole('button', { name: 'Save instructions' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Your draft is kept.')
    expect(instruct).toHaveBeenCalledTimes(attempt)
    expect(field()).toHaveValue('One two')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  }
})

test('leaving with a draft releases the guard', async () => {
  const user = userEvent.setup()
  const { field, onDirtyChange, unmount } = renderField('One')
  await user.type(field(), ' two')
  unmount()
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
})

test('typing back to the saved text follows later saved versions again', async () => {
  const user = userEvent.setup()
  const { field, props, rerender, onDirtyChange } = renderField('One')
  await user.type(field(), '!')
  await user.type(field(), '{Backspace}')
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  rerender(<InstructionField {...props} text="Two" />)
  expect(field()).toHaveValue('Two')
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
})

test('saved text that catches up with the draft releases the guard', async () => {
  const user = userEvent.setup()
  const { field, props, rerender, onDirtyChange } = renderField('One')
  await user.type(field(), ' two')
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  rerender(<InstructionField {...props} text="One two" />)
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  rerender(<InstructionField {...props} text="Later" />)
  expect(field()).toHaveValue('Later')
})

test('a draft stays guarded while the saved instructions become unreadable', async () => {
  const user = userEvent.setup()
  const { field, props, rerender, onDirtyChange } = renderField('One')
  await user.type(field(), ' two')
  rerender(<InstructionField {...props} text={undefined} />)
  expect(field()).toHaveValue('One two')
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  expect(screen.getByRole('button', { name: 'Save instructions' })).toBeDisabled()
  rerender(<InstructionField {...props} text="One" />)
  expect(field()).toHaveValue('One two')
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
})

test.each(['Discard changes', 'Save instructions'])(
  'the focus %s held returns to the field once the button goes',
  async (name) => {
    const user = userEvent.setup()
    const { field } = renderField('One')
    await user.type(field(), ' two')
    screen.getByRole('button', { name }).focus()
    await user.keyboard('{Enter}')

    await waitFor(() => expect(screen.queryByRole('button', { name })).toBeNull())
    expect(field()).toHaveFocus()
  },
)
