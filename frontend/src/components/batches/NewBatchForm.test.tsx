import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { captureSnapshot, TEST_IDS } from '@invimport/contracts/testing'
import { render } from '#/test/render'
import { NewBatchForm } from './NewBatchForm'

type Create = Parameters<typeof NewBatchForm>[0]['create']

afterEach(() => {
  location.hash = ''
})

function show(create: Create = async () => captureSnapshot()) {
  const sent = vi.fn(create)
  const [onDirtyChange, onDiscard] = [vi.fn(), vi.fn()]
  render(<NewBatchForm create={sent} onDirtyChange={onDirtyChange} onDiscard={onDiscard} />)

  const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))

  return { sent, onDirtyChange, onDiscard, press }
}

const title = () => screen.getByRole('textbox', { name: 'Batch title' })

test('a created batch opens, with nothing left unsaved', async () => {
  const { onDirtyChange, press, sent } = show()
  await userEvent.type(title(), 'Bench bag')
  await userEvent.type(screen.getByRole('textbox', { name: 'Human note' }), 'Attic')
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  await press('Create retained batch')

  await waitFor(() => expect(location.hash).toBe(`#${TEST_IDS.batch}`))
  expect(sent.mock.calls).toEqual([[{ title: 'Bench bag', note: 'Attic' }]])
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
})

test('a create that got no answer keeps the input and warns it may be saved', async () => {
  const { onDirtyChange, press } = show(() => Promise.reject(new Error('offline')))
  await userEvent.type(title(), 'Bench bag')
  await press('Create retained batch')

  expect(await screen.findByRole('alert')).toHaveTextContent('Save could not be confirmed.')
  expect(title()).toHaveValue('Bench bag')
  expect(location.hash).toBe('')
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
})

test('discarding clears the input, and is offered only when there is some', async () => {
  const { onDirtyChange, onDiscard, press } = show()
  expect(screen.getAllByRole('button')).toHaveLength(1)
  expect(screen.queryByRole('alert')).toBeNull()
  await userEvent.type(title(), 'Bench')
  await press('Discard new batch input')

  expect(title()).toHaveValue('')
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  expect(onDiscard).toHaveBeenCalledTimes(1)
})
