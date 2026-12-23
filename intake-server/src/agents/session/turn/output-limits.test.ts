import { assert, describe, test } from 'vitest'
import { DEFAULT_LIMITS, HOST_SESSION_LIMITS, TOOL_SESSION_LIMITS } from '#/agents/child/child.ts'
import { claudeLimits, codexLimits } from './output-limits.ts'

describe('output-limits', () => {
  for (const [name, host, claude, codex] of [
    ['the host', {}, HOST_SESSION_LIMITS, HOST_SESSION_LIMITS],
    ['a VM tools session', { guest: true, guestTools: true }, TOOL_SESSION_LIMITS, DEFAULT_LIMITS],
    ['a plain guest', { guest: true }, DEFAULT_LIMITS, DEFAULT_LIMITS],
  ] as const) {
    test(name, () => {
      assert.strictEqual(claudeLimits(host), claude)
      assert.strictEqual(codexLimits(host), codex)
    })
  }
})
