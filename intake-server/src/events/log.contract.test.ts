import { assert } from '@invimport/test-kit/assert'
import { describe, test } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import {
  assertGuarantees,
  CALL_SHAPES,
  CONTRACT_ROLE,
  contractRedactor,
  type Identifiers,
} from '#test/support/log-contract.ts'
import { captureLogs } from '#test/support/logs.ts'
import { log, withLogContext } from './log.ts'

describe('log contract', () => {
  const SURFACES = [
    { name: 'log', logger: () => log, bound: {} },
    {
      name: 'a child with a bound identifier',
      logger: () => log.child({ request_id: 'bound-request' }),
      bound: { request_id: 'bound-request' },
    },
  ] as const

  const CONTEXTS: readonly { name: string; identifiers: Identifiers }[] = [
    { name: 'outside any context', identifiers: {} },
    {
      name: 'inside a context',
      identifiers: { request_id: 'context-request', batch_id: 'context-batch' },
    },
  ]

  for (const surface of SURFACES) {
    for (const context of CONTEXTS) {
      for (const shape of CALL_SHAPES) {
        test(`${surface.name}, ${context.name}: ${shape.name}`, (t) => {
          const time = manualClock()
          useClock(t, time.clock)
          const captured = captureLogs(t, { role: CONTRACT_ROLE, redactor: contractRedactor() })
          const logger = surface.logger()

          assert.doesNotThrow(() => withLogContext(context.identifiers, () => shape.call(logger)))

          // A bound identifier wins over the context's.
          const identifiers = { ...context.identifiers, ...surface.bound }
          const record = assertGuarantees({
            lines: captured.lines,
            level: shape.level,
            time: time.clock.wallNow().toISOString(),
            identifiers,
          })
          shape.check(record, identifiers)
        })
      }
    }
  }

  test('a call below the minimum writes nothing, and one at it writes one line', (t) => {
    useClock(t, manualClock().clock)
    const captured = captureLogs(t, { level: 'warn' })
    for (const shape of CALL_SHAPES) {
      shape.call(log)
    }
    const expected = CALL_SHAPES.filter((shape) => shape.level !== 'info').length
    assert.strictEqual(captured.lines.length, expected)
    assert.deepEqual(
      captured.records.filter((record) => record.level === 'info'),
      [],
    )
  })
})
