import { act, renderHook } from '@testing-library/react'
import { beforeEach, expect, test, vi } from 'vitest'
import { signInBootstrapReply } from '@invimport/contracts/testing'
import { createWriteGate } from '#/lifecycle/write-gate'
import { fail, fakeIntake } from '#/test/fake-intake'
import { fakeSessionChannel } from '#/test/session-channel'
import { useAccess } from './useAccess'

const { reloadPage } = vi.hoisted(() => ({ reloadPage: vi.fn() }))
vi.mock('#/browser/reload-page', () => ({ reloadPage }))

const TOKEN = 'c'.repeat(64)
let channel: ReturnType<typeof fakeSessionChannel>

beforeEach(() => {
  channel = fakeSessionChannel()
  reloadPage.mockReset()
})

/** A page whose bootstrap answers the test applies itself. */
function page(unsaved = false) {
  const intake = fakeIntake()
  vi.stubGlobal('fetch', intake.fetch)
  const options = {
    gate: createWriteGate(),
    readAgain: vi.fn(async () => undefined),
    hasUnsavedInput: () => unsaved,
    releaseInput: vi.fn(),
    onCleared: vi.fn(),
  }
  const hook = renderHook(() => useAccess(options))

  const answer = (...given: Parameters<typeof signInBootstrapReply>) =>
    act(() =>
      hook.result.current.store.apply({
        type: 'answered',
        answer: signInBootstrapReply(...given),
      }),
    )

  return { ...options, intake, answer, now: () => hook.result.current }
}

test('the gate follows the page’s access before anything renders', () => {
  const { gate, answer, now } = page()
  expect(gate.blocked()).toBeNull()
  expect(now().control).toBeNull()
  answer({ status: 'sign_in_required' })
  expect(gate.blocked()).toBe('no_access')
  answer()
  expect(gate.blocked()).toBeNull()
  expect(channel.sent).toEqual(['signed_in'])
})

test('checking again asks InvenTree through the session, then reads what came of it', async () => {
  const { intake, answer, now, readAgain } = page()
  intake.on('POST /api/v1/session/check', () => ({ status: 'checked' }))
  answer({ status: 'access_unverified' })
  await act(async () => now().control!.checkAgain())
  expect(intake.requests.map((request) => request.path)).toEqual(['/api/v1/session/check'])
  expect(readAgain).toHaveBeenCalledOnce()

  // Without a session there is nothing to check.
  answer({ status: 'setup_required' })
  await act(async () => now().control!.checkAgain())
  expect(intake.requests).toHaveLength(1)
  expect(readAgain).toHaveBeenCalledTimes(2)
})

test('a session already over counts as signed out', async () => {
  const { intake, answer, now, onCleared, gate } = page()
  intake.on('POST /api/v1/session/sign-out', () =>
    fail(401, 'sign_in_required', 'none', 'Sign in with InvenTree.'),
  )
  answer({ csrf_token: TOKEN })
  const left = gate.bound()
  await act(async () => now().control!.signOut())
  await vi.waitFor(() => expect(onCleared).toHaveBeenCalledOnce())
  expect(now().page).toMatchObject({ view: 'new', signedOut: 'here' })
  expect(channel.sent).toContain('signed_out')
  await expect(left('/api/v1/header-work')).rejects.toThrow()
})

test('a refused sign-out keeps the workspace and reads the current token', async () => {
  const { intake, answer, now, onCleared, readAgain } = page()
  intake.on('POST /api/v1/session/sign-out', () =>
    fail(403, 'access_denied', 'none', 'Command authorization refused.'),
  )
  answer({ csrf_token: TOKEN })
  await act(async () => now().control!.signOut())
  await vi.waitFor(() => expect(now().control!.signOutState).toBe('failed'))
  expect(onCleared).not.toHaveBeenCalled()
  expect(readAgain).toHaveBeenCalledOnce()
  expect(channel.sent).not.toContain('signed_out')

  answer({ status: 'access_unverified' })
  expect(now().control!.signOutState).toBe('idle')
})

test('another tab’s sign-out covers unsaved input here, and clears a page without any', () => {
  const dirty = page(true)
  dirty.answer()
  channel.hear('signed_out')
  expect(dirty.now().page.view).toBe('covered')
  expect(dirty.onCleared).not.toHaveBeenCalled()
  act(() => dirty.now().control!.discard())
  expect(dirty.releaseInput).toHaveBeenCalled()
  expect(dirty.onCleared).toHaveBeenCalledOnce()

  const clean = page()
  clean.answer()
  channel.hear('signed_out')
  expect(clean.now().page.view).toBe('new')
  expect(clean.onCleared).toHaveBeenCalledOnce()
})

test('another workspace reloads at once only with nothing unsaved', () => {
  const other = { target_id: '70000000-0000-4000-8000-0000000000cc' }
  const dirty = page(true)
  dirty.answer()
  dirty.answer(other)
  expect(reloadPage).not.toHaveBeenCalled()
  const clean = page()
  clean.answer()
  clean.answer(other)
  expect(reloadPage).toHaveBeenCalledOnce()
})
