import type { ComponentProps } from 'react'
import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import {
  MAX_INVENTORY_TOKEN_LENGTH,
  type ConnectionStatusDto,
  type InventoryCredentialDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { ApiTokenRow } from './ApiTokenRow'

type Observations = NonNullable<ComponentProps<typeof ApiTokenRow>['observations']>
type Target = ConnectionStatusDto['target']

const environment: InventoryCredentialDto = {
  credential_source: 'environment',
  credential_saved_at: null,
}
const saved: InventoryCredentialDto = {
  credential_source: 'saved',
  credential_saved_at: '2026-11-06T09:00:00.000Z',
}
const reachable: Target = {
  state: 'reachable',
  freshness: 'fresh',
  observed_at: '2026-11-06T09:00:00.000Z',
  failure_code: null,
  navigation_url: null,
  kind: 'configured',
  label: 'Bench target',
}

function show({
  credential = environment,
  target = reachable,
  current = true,
}: { credential?: InventoryCredentialDto; target?: Target; current?: boolean } = {}) {
  const commands = {
    replaceToken: vi.fn<(token: string) => Promise<InventoryCredentialDto>>(async () => saved),
    revertToken: vi.fn(async () => environment),
  }
  const onDirtyChange = vi.fn()
  const check = { isPending: false, isError: false, mutate: vi.fn() }
  render(
    <ApiTokenRow
      target={target}
      current={current}
      observations={{ credential, check, ...commands } as unknown as Observations}
      onDirtyChange={onDirtyChange}
    />,
  )

  return { ...commands, check, onDirtyChange }
}

const button = (name: string) => screen.getByRole('button', { name })

const press = (name: string) => userEvent.click(button(name))

const field = () => screen.getByLabelText('New API token')

const refusal = (code: string) => new IntakeRequestError(409, code)

async function submit(token: string) {
  await press('Replace token…')
  await userEvent.type(field(), token)
  await press('Check and save')
}

test.each<[string, Target, boolean]>([
  ['Accepted', reachable, true],
  ['Refused', { ...reachable, state: 'unavailable', failure_code: 'unauthorized' }, true],
  ['Unavailable', { ...reachable, state: 'unavailable', failure_code: 'timeout' }, true],
  ['Unavailable', reachable, false],
])('the token reads %s', (status, target, current) => {
  show({ target, current })
  expect(screen.getByText(new RegExp(`^${status}`))).toBeVisible()
})

test('the token in use is described by where it came from', () => {
  show({ credential: saved })
  expect(screen.getByText(/^Using the token saved here on .*2026/)).toBeVisible()
  expect(button('Use the environment token…')).toBeVisible()
})

test('the environment’s token cannot be deleted from here', () => {
  show()
  expect(screen.getByText('Using the token from the server’s environment.')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Use the environment token…' })).toBeNull()
})

test('without the header’s reads there is nothing to act with', () => {
  render(<ApiTokenRow target={undefined} current={false} observations={null} />)
  expect(screen.getByText('Unavailable')).toBeVisible()
  expect(screen.queryByRole('button')).toBeNull()
})

test('the connection can be checked again', async () => {
  const { check } = show()
  await press('Check now')
  expect(check.mutate).toHaveBeenCalledOnce()
})

test('a saved token leaves the page, and focus goes back to where it began', async () => {
  const { replaceToken, onDirtyChange } = show()
  await press('Replace token…')
  expect(field()).toHaveFocus()
  expect(field()).toHaveAttribute('type', 'password')
  await userEvent.type(field(), 'inv-abc')
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  await press('Check and save')

  expect(replaceToken).toHaveBeenCalledExactlyOnceWith('inv-abc')
  expect(await screen.findByRole('status')).toHaveTextContent('Saved. Reads now use this token.')
  expect(screen.queryByLabelText('New API token')).toBeNull()
  expect(button('Replace token…')).toHaveFocus()
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  await press('Replace token…')
  expect(field()).toHaveValue('')
  expect(screen.queryByRole('status')).toBeNull()
})

test.each([
  ['', 'Paste a token first.'],
  ['two words', 'A token has no spaces and is at most 4,096 characters.'],
  ['x'.repeat(MAX_INVENTORY_TOKEN_LENGTH + 1), 'A token has no spaces and is at most'],
])('a token that can’t be one is never sent: %#', async (token, problem) => {
  const { replaceToken } = show()
  await press('Replace token…')
  if (token) {
    await userEvent.click(field())
    await userEvent.paste(token)
  }
  await press('Check and save')
  expect(screen.getByText(new RegExp(problem))).toBeVisible()
  expect(replaceToken).not.toHaveBeenCalled()
  await userEvent.type(field(), 'x')
  expect(screen.queryByText(new RegExp(problem))).toBeNull()
})

test('the longest token allowed is sent', async () => {
  const { replaceToken } = show()
  const longest = 'x'.repeat(MAX_INVENTORY_TOKEN_LENGTH)
  await press('Replace token…')
  await userEvent.click(field())
  await userEvent.paste(longest)
  await press('Check and save')
  expect(replaceToken).toHaveBeenCalledExactlyOnceWith(longest)
})

test.each([
  ['token_refused', /InvenTree refused this token\. Nothing was saved/],
  ['target_unavailable', /InvenTree couldn’t be reached to check this token/],
  ['secret_store_unavailable', /The server has nowhere to save a token/],
  ['credential_change_in_progress', /Another token change is still running/],
  ['something_else', /The server didn’t confirm the change/],
])('a save refused with %s is explained, and what was typed is kept', async (code, words) => {
  const { replaceToken } = show()
  replaceToken.mockRejectedValueOnce(refusal(code))
  await submit('inv-abc')
  expect(await screen.findByRole('status')).toHaveTextContent(words)
  expect(field()).toHaveValue('inv-abc')
})

test('a lost answer never says the save failed', async () => {
  const { replaceToken } = show()
  replaceToken.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await submit('inv-abc')
  expect(await screen.findByRole('status')).toHaveTextContent(
    'The server didn’t confirm the change.',
  )
})

test('while a token is checked it can’t be edited, sent twice or cancelled', async () => {
  const { replaceToken } = show()
  const checking = deferred<InventoryCredentialDto>()
  replaceToken.mockReturnValueOnce(checking.promise)
  await submit('inv-abc')
  expect(field()).toHaveAttribute('readonly')
  await press('Checking…')
  await press('Cancel')
  expect(field()).toHaveValue('inv-abc')
  expect(replaceToken).toHaveBeenCalledOnce()
  await act(async () => checking.resolve(saved))
  expect(screen.queryByLabelText('New API token')).toBeNull()
})

test('cancelling forgets what was typed', async () => {
  const { replaceToken, onDirtyChange } = show()
  await press('Replace token…')
  await userEvent.type(field(), 'inv-abc')
  await press('Cancel')
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  expect(button('Replace token…')).toHaveFocus()
  await press('Replace token…')
  expect(field()).toHaveValue('')
  expect(replaceToken).not.toHaveBeenCalled()
})

test('deleting the saved token is confirmed first, and keeping it is the default', async () => {
  const { revertToken } = show({ credential: saved })
  await press('Use the environment token…')
  expect(button('Keep the saved token')).toHaveFocus()
  await press('Keep the saved token')
  expect(revertToken).not.toHaveBeenCalled()
  expect(button('Use the environment token…')).toHaveFocus()

  await press('Use the environment token…')
  await press('Delete and use the environment token')
  expect(revertToken).toHaveBeenCalledOnce()
  expect(await screen.findByRole('status')).toHaveTextContent(
    'Reads use the environment token again.',
  )
  expect(button('Replace token…')).toHaveFocus()
})

test('while a token is deleted, neither answer can be pressed again', async () => {
  const { revertToken } = show({ credential: saved })
  const deleting = deferred<InventoryCredentialDto>()
  revertToken.mockReturnValueOnce(deleting.promise)
  await press('Use the environment token…')
  await press('Delete and use the environment token')
  await press('Deleting…')
  await press('Keep the saved token')
  expect(button('Deleting…')).toBeVisible()
  expect(revertToken).toHaveBeenCalledOnce()
  await act(async () => deleting.resolve(environment))
  expect(screen.queryByRole('group', { name: 'Use the environment token' })).toBeNull()
})

test('a refused delete is explained and can be tried again', async () => {
  const { revertToken } = show({ credential: saved })
  revertToken.mockRejectedValueOnce(refusal('credential_change_in_progress'))
  await press('Use the environment token…')
  await press('Delete and use the environment token')
  expect(await screen.findByRole('status')).toHaveTextContent(
    /Another token change is still running/,
  )
  expect(button('Use the environment token…')).toHaveFocus()
})
