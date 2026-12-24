import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { MediaTextEditor } from './MediaTextEditor'

type Props = Parameters<typeof MediaTextEditor>[0]

function show(props: Partial<Props> = {}) {
  const calls = {
    onSave: vi.fn<Props['onSave']>(async () => true),
    onCancel: vi.fn(),
    onDirtyChange: vi.fn(),
  }

  const editor = (more: Partial<Props> = {}) => (
    <MediaTextEditor
      label="File name"
      action="Rename"
      text="a.jpg"
      revision="7"
      maximum={8}
      disabled={false}
      pending={false}
      {...calls}
      {...props}
      {...more}
    />
  )

  const { rerender } = render(editor())

  return {
    ...calls,
    field: screen.getByRole('textbox', { name: 'File name' }),
    update: (more: Partial<Props>) => rerender(editor(more)),
  }
}

const submit = () => userEvent.click(screen.getByRole('button', { name: 'Rename' }))

test('a change is saved over the revision it was read at', async () => {
  const { field, onCancel, onDirtyChange, onSave, update } = show({ trim: true })
  expect(field.tagName).toBe('INPUT')
  expect(screen.getByRole('button', { name: 'Rename' })).toBeDisabled()
  await userEvent.clear(field)
  await userEvent.type(field, ' b.jpg ')
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  update({ revision: '8' })
  await submit()

  await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1))
  expect(onSave.mock.calls).toEqual([['b.jpg', '7']])
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
})

test('text that isn’t trimmed is saved as typed', async () => {
  const { field, onSave } = show({ multiline: true })
  expect(field.tagName).toBe('TEXTAREA')
  await userEvent.type(field, ' ')
  await submit()
  await waitFor(() => expect(onSave.mock.calls).toEqual([['a.jpg ', '7']]))
})

test('an unconfirmed save keeps the edit open', async () => {
  const onSave = vi.fn(async () => false)
  const { field, onCancel, onDirtyChange } = show({ onSave })
  await userEvent.type(field, 'x')
  await submit()
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))

  expect(field).toHaveValue('a.jpgx')
  expect(onCancel).not.toHaveBeenCalled()
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
})

test.each([
  ['  ', 'Enter a nonempty name.'],
  ['😀'.repeat(8), null],
  ['😀'.repeat(9), 'At most 8 characters.'],
])('a name of %j is refused with %s', async (name, refusal) => {
  // Twice the limit in UTF-16 units still leaves room to type a ninth emoji over it.
  const { field, onSave } = show({ trim: true, maximum: 8 })
  field.removeAttribute('maxlength')
  await userEvent.clear(field)
  await userEvent.type(field, name)
  await submit()

  if (refusal) {
    expect(await screen.findByRole('alert')).toHaveTextContent(refusal)
    expect(onSave).not.toHaveBeenCalled()
  } else {
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
  }
})

test('discarding closes it, except while a request is unresolved', async () => {
  const { onCancel, onDirtyChange, update } = show()
  const discard = screen.getByRole('button', { name: 'Discard file name edits' })
  await userEvent.click(discard)
  expect(onCancel).toHaveBeenCalledTimes(1)
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)

  expect(screen.queryByText(/^Resolve the retained request/)).toBeNull()
  update({ pending: true })
  expect(discard).toBeDisabled()
  expect(screen.getByText(/^Resolve the retained request/)).toBeVisible()
})
