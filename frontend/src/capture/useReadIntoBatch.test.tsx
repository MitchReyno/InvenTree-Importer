import type { ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { CaptureObservationDto } from '@invimport/contracts'
import { BatchCommandsProvider } from '#/context'
import { deferred } from '#/test/deferred'
import { maker, observationOf } from '#/test/inventree-picks'
import { batch } from '#/test/records-stage'
import { useReadIntoBatch } from './useReadIntoBatch'

const nexperia = maker('701', 'Nexperia')
const read = observationOf(nexperia, batch)

function start(unfit: () => string | null = () => null) {
  const slow = deferred<CaptureObservationDto | null>()
  const told = { onRead: vi.fn(), onUnfit: vi.fn(), onReading: vi.fn() }
  const commands = { observe: () => slow.promise } as unknown as Parameters<
    typeof BatchCommandsProvider
  >[0]['value']

  const wrapper = ({ children }: { children: ReactNode }) => (
    <BatchCommandsProvider value={commands}>{children}</BatchCommandsProvider>
  )

  const { result } = renderHook(() => useReadIntoBatch({ unfit, ...told }), { wrapper })
  act(() => void result.current.read('company', nexperia))
  expect(result.current.reading).toBe('Nexperia')
  return { result, slow, ...told }
}

test('a record is given once read, before the read is said to end', async () => {
  const { slow, onRead, onReading } = start()
  expect(onReading.mock.calls).toEqual([[true]])
  await act(async () => slow.resolve(read))
  expect(onRead).toHaveBeenCalledExactlyOnceWith(read)
  expect(onReading.mock.calls).toEqual([[true], [false]])
  expect(onRead.mock.invocationCallOrder[0]).toBeLessThan(onReading.mock.invocationCallOrder[1])
})

test('a cancelled read gives nothing, and ends at once', async () => {
  const { result, slow, onRead, onReading } = start()
  act(() => result.current.cancel())
  expect(onReading.mock.calls).toEqual([[true], [false]])
  await act(async () => slow.resolve(read))
  expect(onRead).not.toHaveBeenCalled()
  expect(result.current.problem).toBe('')
})

test('a record that no longer fits is refused, with why', async () => {
  const { result, slow, onRead, onUnfit } = start(() => 'isn’t a manufacturer now')
  await act(async () => slow.resolve(read))
  expect(onRead).not.toHaveBeenCalled()
  expect(onUnfit).toHaveBeenCalledOnce()
  expect(result.current.problem).toBe(
    '“Nexperia” isn’t a manufacturer now. The earlier choice is kept.',
  )
})
