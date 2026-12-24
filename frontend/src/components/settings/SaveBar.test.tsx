import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { SaveBar, type SaveState } from './SaveBar'

type Props = Parameters<typeof SaveBar>[0]

function show(state: SaveState, props: Partial<Props> = {}) {
  const calls = { onSave: vi.fn(), onRetry: vi.fn(), onReload: vi.fn(), onDiscard: vi.fn() }
  const { container } = render(<SaveBar state={state} busy={false} dirty {...calls} {...props} />)

  return { ...calls, container }
}

const names = () => screen.queryAllByRole('button').map((button) => button.textContent)

const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))

test('nothing shows until there is an edit or something to say', () => {
  const { container } = show('idle', { dirty: false })
  expect(container).toBeEmptyDOMElement()
})

test('an edit can be saved or dropped', async () => {
  const { onSave, onDiscard } = show('idle', { label: 'Save defaults' })
  expect(screen.queryByRole('status')).toBeNull()
  expect(names()).toEqual(['Save defaults', 'Discard my edit'])
  await press('Save defaults')
  await press('Discard my edit')
  expect([onSave.mock.calls.length, onDiscard.mock.calls.length]).toEqual([1, 1])
})

test('a save under way can’t be sent again or dropped', async () => {
  const { onSave } = show('saving', { busy: true })
  expect(names()).toEqual(['Saving…'])
  await press('Saving…')
  expect(onSave).not.toHaveBeenCalled()
})

test('a save waits for another form’s, and its edit can still be dropped', async () => {
  const { onSave, onDiscard } = show('idle', { waiting: true })
  await press('Save')
  expect(onSave).not.toHaveBeenCalled()
  await press('Discard my edit')
  expect(onDiscard).toHaveBeenCalledOnce()
})

test.each<[SaveState, string[]]>([
  ['conflict', ['Reload', 'Discard my edit']],
  ['failed', ['Try again', 'Reload', 'Discard my edit']],
  ['reloadFailed', ['Reload', 'Discard my edit']],
  // Only a Reload can say whether this one was saved.
  ['unresolved', ['Reload']],
])('after %s, Save waits and the way out is offered', async (state, offered) => {
  const { onSave, onReload } = show(state)
  expect(screen.getByRole('alert')).toBeVisible()
  expect(names()).toEqual(['Save', ...offered])
  await press('Save')
  expect(onSave).not.toHaveBeenCalled()
  await press('Reload')
  expect(onReload).toHaveBeenCalledOnce()
})

test('an unanswered save is sent again as it was', async () => {
  const { onRetry, onSave } = show('failed')
  await press('Try again')
  expect(onRetry).toHaveBeenCalledOnce()
  expect(onSave).not.toHaveBeenCalled()
})

test('a form that can’t resend offers only Reload and Discard', () => {
  show('failed', { onRetry: undefined })
  expect(names()).toEqual(['Save', 'Reload', 'Discard my edit'])
})

test('a way out isn’t offered twice while it runs', () => {
  show('failed', { busy: true })
  for (const name of ['Try again', 'Reload', 'Discard my edit']) {
    expect(screen.getByRole('button', { name })).toHaveAttribute('aria-disabled', 'true')
  }
})

test('a confirmed save says what it means for the form', () => {
  show('saved', { dirty: false, savedMessage: 'Saved. New batches start with these.' })
  expect(screen.getByRole('status')).toHaveTextContent('Saved. New batches start with these.')
  expect(names()).toEqual([])
})

test('refused settings can be fixed and saved again', async () => {
  const { onSave } = show('invalid')
  expect(screen.getByRole('status')).toHaveTextContent('Check the fields above and save again.')
  await press('Save')
  expect(onSave).toHaveBeenCalledOnce()
})
