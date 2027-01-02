import { assert, describe, test } from 'vitest'
import { fencePermits, type FencedWrite, type LockHolder } from './process-lock.service.ts'

describe('process-lock', () => {
  const fence = {
    backendPid: 41_207,
    backendStartMicros: '1795592604243857',
  }

  const cases: [string, LockHolder, FencedWrite, boolean][] = [
    [
      'this process holds the lock: ownership',
      { backendPid: 41_207, backendStartMicros: '1795592604243857' },
      'ownership',
      true,
    ],
    [
      'this process holds the lock: settlement',
      { backendPid: 41_207, backendStartMicros: '1795592604243857' },
      'settlement',
      true,
    ],
    [
      'another process holds it: ownership',
      { backendPid: 52_881, backendStartMicros: '1795592611000001' },
      'ownership',
      false,
    ],
    [
      'another process holds it: settlement',
      { backendPid: 52_881, backendStartMicros: '1795592611000001' },
      'settlement',
      false,
    ],
    // A reused PID is another connection, so it is another holder.
    [
      'the same PID started later: ownership',
      { backendPid: 41_207, backendStartMicros: '1795592699000000' },
      'ownership',
      false,
    ],
    [
      'the same PID started later: settlement',
      { backendPid: 41_207, backendStartMicros: '1795592699000000' },
      'settlement',
      false,
    ],
    // A holder whose start time this role can't see can't be shown to be this process.
    [
      'a holder with no visible start: ownership',
      { backendPid: 41_207, backendStartMicros: null },
      'ownership',
      false,
    ],
    [
      'a holder with no visible start: settlement',
      { backendPid: 41_207, backendStartMicros: null },
      'settlement',
      false,
    ],
    ['no process holds it: ownership', null, 'ownership', false],
    ['no process holds it: settlement', null, 'settlement', true],
  ]

  for (const [name, holder, write, permitted] of cases) {
    test(`fence: ${name}`, () => {
      assert.strictEqual(fencePermits(fence, holder, write), permitted)
    })
  }
})
