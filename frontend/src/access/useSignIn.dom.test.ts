import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { deferred } from '#/test/deferred'
import { fail, fakeIntake } from '#/test/fake-intake'
import { useSignIn } from './useSignIn'

const ADDRESS = 'https://inventree.test/o/authorize?state=abc'
const START = 'POST /api/v1/session/sign-in'

afterEach(() => {
  history.replaceState(null, '', '/')
})

function openedTab() {
  const tab = { opener: window as unknown, location: { replace: vi.fn() }, close: vi.fn() }
  const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
  return { tab, open }
}

function server() {
  const intake = fakeIntake()
  vi.stubGlobal('fetch', intake.fetch)
  return intake
}

test('opens the tab in the click, cuts it off from this page, then sends it to InvenTree', async () => {
  history.replaceState(null, '', '/?sign_in=failed#batch')
  const intake = server()
  const answer = deferred<{ authorization_url: string }>()
  intake.on(START, () => answer.promise)
  const { tab, open } = openedTab()
  const { result } = renderHook(useSignIn)
  expect(result.current.attempt).toEqual({ phase: 'failed', reason: 'failed' })

  act(() => void result.current.start())
  expect(open).toHaveBeenCalledWith('', '_blank')
  expect(tab.opener).toBeNull()
  expect(result.current.attempt).toEqual({ phase: 'opening' })
  expect(tab.location.replace).not.toHaveBeenCalled()

  await act(async () => answer.resolve({ authorization_url: ADDRESS }))
  await vi.waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith(ADDRESS))
  expect(result.current.attempt).toEqual({ phase: 'waiting', address: ADDRESS })
  expect(intake.requests[0].body).toEqual({ return_path: '/#batch' })

  act(() => result.current.reset())
  expect(result.current.attempt).toEqual({ phase: 'idle' })
})

test('a blocked tab still leaves its address to open', async () => {
  server().on(START, () => ({ authorization_url: ADDRESS }))
  vi.spyOn(window, 'open').mockReturnValue(null)
  const { result } = renderHook(useSignIn)
  await act(async () => result.current.start())
  expect(result.current.attempt).toEqual({ phase: 'waiting', address: ADDRESS })
})

test.each([
  ['sign_in_unavailable', 503, 'unavailable'],
  ['setup_required', 503, 'failed'],
] as const)('%s closes the empty tab and says why', async (code, status, reason) => {
  server().on(START, () => fail(status, code, 'wait', 'Refused.'))
  const { tab } = openedTab()
  const { result } = renderHook(useSignIn)
  await act(async () => result.current.start())
  expect(tab.close).toHaveBeenCalled()
  expect(result.current.attempt).toEqual({ phase: 'failed', reason })
})
