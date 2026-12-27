import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { AgentsPageContext } from '#/context'
import { render } from '#/test/render'
import { problemAnchorId } from './FieldMark'
import { PageSaveBar } from './PageSaveBar'
import type { AgentsPage } from './useAgentsPage'

const change = (key: string, label: string) => ({ key, label }) as AgentsPage['changes'][number]

const edits = [change('session_concurrency', 'Sessions'), change('default_provider', 'Default')]

const problem = (key: string, code: string, text: string) =>
  ({ key, code, text }) as AgentsPage['problems'][number]

function show(page: Partial<AgentsPage>) {
  const calls = {
    save: vi.fn(),
    saveRest: vi.fn(),
    tryAgain: vi.fn(),
    reload: vi.fn(),
    discard: vi.fn(),
  }
  const value = {
    changes: edits,
    problems: [],
    status: { kind: 'idle' },
    unsettled: false,
    changedElsewhere: false,
    busy: false,
    ...calls,
    ...page,
  } as unknown as AgentsPage
  render(
    <AgentsPageContext.Provider value={value}>
      <PageSaveBar />
      <div id={problemAnchorId('default_provider')} tabIndex={-1}>
        Default provider
      </div>
    </AgentsPageContext.Provider>,
  )

  return calls
}

const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))

const buttons = () => screen.queryAllByRole('button').map((button) => button.textContent)

test('an untouched page has no bar', () => {
  show({ changes: [] })
  expect(buttons()).toEqual([])
})

test('unsaved changes are counted and named, to save or discard', async () => {
  const { save, discard } = show({})
  expect(screen.getByRole('status')).toHaveTextContent('2 unsaved changesSessions, Default')
  await press('Save changes')
  expect(save).toHaveBeenCalledOnce()
  await press('Discard')
  expect(discard).toHaveBeenCalledOnce()
})

test('one change is counted as one', () => {
  show({ changes: edits.slice(0, 1) })
  expect(screen.getByRole('status')).toHaveTextContent('1 unsaved changeSessions')
})

test('nothing can be pressed while a save is being sent', () => {
  show({ status: { kind: 'saving' }, unsettled: true, busy: true })
  expect(screen.getByRole('status')).toHaveTextContent('Saving…')
  for (const button of screen.getAllByRole('button')) {
    expect(button).toBeDisabled()
  }
})

test.each<[AgentsPage['status'], string, string[], 'tryAgain' | 'reload' | 'saveRest']>([
  [{ kind: 'failed' }, 'Nothing was changed.', ['Discard', 'Try again'], 'tryAgain'],
  [{ kind: 'unconfirmed' }, 'It may have saved.', ['Try again'], 'tryAgain'],
  [{ kind: 'unprovable' }, 'can no longer be confirmed', ['Reload'], 'reload'],
  [{ kind: 'savedUnread' }, 'couldn’t be read just now', ['Reload'], 'reload'],
  [
    { kind: 'expired', key: 'credentials.claude.api_key', canSaveRest: true },
    'Claude’s new key wasn’t saved in time',
    ['Discard', 'Save the rest'],
    'saveRest',
  ],
])('after $kind the bar says what can be done', async (status, words, offered, does) => {
  const calls = show({ status })
  expect(screen.getByRole('alert')).toHaveTextContent(words)
  expect(buttons()).toEqual(offered)
  await press(offered.at(-1)!)
  expect(calls[does]).toHaveBeenCalledOnce()
})

test('with nothing else to save, an expired credential leaves only Discard', () => {
  show({ status: { kind: 'expired', key: 'credentials.codex.subscription', canSaveRest: false } })
  expect(screen.getByRole('alert')).toHaveTextContent('Codex’s new sign-in')
  expect(buttons()).toEqual(['Discard'])
})

test('a refused save counts its problems and leads to the first', async () => {
  show({
    status: { kind: 'invalid' },
    problems: [
      problem('default_provider', 'provider_off', 'Codex is the default provider, but it’s off.'),
      problem('stage_selections.images', 'provider_off', 'Codex is off.'),
    ],
  })
  expect(screen.getByRole('alert')).toHaveTextContent('Can’t save: 2 problems')
  await press('Show first problem')
  expect(screen.getByText('Default provider')).toHaveFocus()
})

test('with no provider on, the bar itself says so', () => {
  const words = 'Turn on at least one provider'
  show({ status: { kind: 'invalid' }, problems: [problem('providers', 'no_provider', words)] })
  expect(screen.getByRole('alert')).toHaveTextContent(`Can’t save: 1 problem${words}`)
  expect(buttons()).toEqual(['Discard', 'Save changes'])
})

test('once every problem is fixed it is an ordinary draft again', () => {
  show({ status: { kind: 'invalid' } })
  expect(screen.getByRole('status')).toHaveTextContent('2 unsaved changes')
})

test.each([
  [
    1,
    'Your 1 edit stays on screen until you do, so you can copy it. Reload discards it and releases any checked credential.',
  ],
  [
    2,
    'Your 2 edits stay on screen until you do, so you can copy them. Reload discards them and releases any checked credential.',
  ],
])('settings changed elsewhere only reload, with %i edits to copy', async (count, words) => {
  const { save, reload } = show({ changedElsewhere: true, changes: edits.slice(0, count) })
  expect(screen.getByRole('alert')).toHaveTextContent(words)
  await press('Save changes')
  expect(save).not.toHaveBeenCalled()
  await press('Reload')
  expect(reload).toHaveBeenCalledOnce()
})

test('any other single problem is marked where it is, not in the bar', () => {
  const words = 'Choose a default model for Codex.'
  const only = problem('providers.codex.default_model', 'invalid_model', words)
  show({ status: { kind: 'invalid' }, problems: [only] })
  expect(screen.getByRole('alert')).toHaveTextContent('Each problem is marked where it is.')
  expect(screen.getByRole('alert')).not.toHaveTextContent(words)
})
