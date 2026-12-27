import { expect, it, vi } from 'vitest'
import type { RawOutputReader } from '#/components/agents/RawOutputDialog'
import { rawOutputReader } from './raw-output'

it('rawOutputReader takes a client only when it has both reads', () => {
  const rawOutput = vi.fn<RawOutputReader['rawOutput']>()
  const rawOutputTurn = vi.fn<RawOutputReader['rawOutputTurn']>()

  expect(rawOutputReader({ rawOutput, rawOutputTurn })).toEqual({ rawOutput, rawOutputTurn })
  expect(rawOutputReader({ rawOutput })).toBeUndefined()
  expect(rawOutputReader({ rawOutputTurn })).toBeUndefined()
  expect(rawOutputReader(undefined)).toBeUndefined()
})
