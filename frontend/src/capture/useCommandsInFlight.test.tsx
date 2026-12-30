import { act, renderHook } from '@testing-library/react'
import { expect, test } from 'vitest'
import { deferred } from '#/test/deferred'
import { useCommandsInFlight } from './useCommandsInFlight'

test('commands are in flight, since what was read when the first was sent, until all are answered', async () => {
  const { result, rerender } = renderHook(({ newest }) => useCommandsInFlight(newest), {
    initialProps: { newest: '12' },
  })
  const first = deferred<string>()
  const second = deferred<string>()
  let sent!: Promise<string>
  let refused!: Promise<unknown>
  act(() => {
    sent = result.current.track(() => first.promise)
  })
  rerender({ newest: '13' })
  act(() => {
    refused = result.current.track(() => second.promise).catch((error: Error) => error.message)
  })
  expect(result.current.sentAt).toBe('12')

  await act(async () => first.resolve('saved'))
  expect(await sent).toBe('saved')
  expect(result.current.sentAt).toBe('12')
  await act(async () => second.reject(new Error('refused')))
  expect(await refused).toBe('refused')
  expect(result.current.sentAt).toBeUndefined()
  expect(result.current.inFlightNow()).toBe(false)
})
