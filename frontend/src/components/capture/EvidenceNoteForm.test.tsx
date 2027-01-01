import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureEdit } from '#/capture/types'
import { render } from '#/test/render'
import { EvidenceNoteForm } from './EvidenceNoteForm'

function show(saved: Awaited<ReturnType<CaptureEdit>> = true) {
  const edit = vi.fn<CaptureEdit>(async () => saved)
  const [onDirtyChange, onClose] = [vi.fn(), vi.fn()]
  render(
    <EvidenceNoteForm
      disabled={false}
      edit={edit}
      onDirtyChange={onDirtyChange}
      onClose={onClose}
    />,
  )

  const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))

  return { edit, onClose, onDirtyChange, press, field: screen.getByRole('textbox') }
}

test('a saved note belongs to the batch, and closes the form', async () => {
  const { edit, field, onClose, onDirtyChange, press } = show()
  expect(field).toHaveFocus()
  await userEvent.type(field, 'Two reels')
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  await press('Save note')

  expect(edit.mock.calls).toEqual([[{ kind: 'note', subject_id: null, text: 'Two reels' }]])
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('a note that was not saved keeps its text and stays open', async () => {
  const { field, onClose, onDirtyChange, press } = show(false)
  await userEvent.type(field, 'Two reels')
  await press('Save note')

  expect(field).toHaveValue('Two reels')
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  expect(onClose).not.toHaveBeenCalled()
})

test('a blank note is refused, and one discarded is not sent', async () => {
  const { edit, field, onClose, press } = show()
  await userEvent.type(field, '  ')
  await press('Save note')
  expect(await screen.findByRole('alert')).toHaveTextContent('Enter the note text.')
  await press('Discard note')

  expect(edit).not.toHaveBeenCalled()
  expect(onClose).toHaveBeenCalledTimes(1)
})
