import { describe, expect, test } from 'vitest'
import type { ReadinessReason } from '@invimport/contracts'
import { fixtureScope } from '#/test/render'
import { agentReadinessKey, readinessLine } from './agent-readiness'

describe('the readiness strip’s wording', () => {
  test('agents that can run have no warning', () => {
    expect(readinessLine({ state: 'ready' })).toBeNull()
  })

  test('with no provider able to run, each provider’s reason is named', () => {
    expect(
      readinessLine({
        state: 'no_provider_can_run',
        reasons: { claude: 'refused', codex: 'off' },
      }),
    ).toEqual({
      headline: 'No provider can run agents.',
      detail: 'New agent sessions won’t start: Claude’s credential was refused, and Codex is off.',
    })
  })

  const clauses: [ReadinessReason, string, string][] = [
    ['off', 'Codex is off', 'It is off.'],
    ['missing', 'Codex has no credential saved', 'It has no credential saved.'],
    ['signed_out', 'Codex is signed out', 'It is signed out.'],
    ['refused', 'Codex’s credential was refused', 'Its credential was refused.'],
    ['turn_refused', 'Codex’s last session couldn’t sign in', 'Its last session couldn’t sign in.'],
  ]

  test.each(clauses)(
    'the reason %s reads the same in both warnings',
    (reason, clause, sentence) => {
      const none = readinessLine({
        state: 'no_provider_can_run',
        reasons: { claude: 'off', codex: reason },
      })
      expect(none?.detail).toBe(`New agent sessions won’t start: Claude is off, and ${clause}.`)

      const fallback = readinessLine({ state: 'default_cannot_run', provider: 'codex', reason })
      expect(fallback).toEqual({
        headline: 'Codex, the default provider, can’t run agents.',
        detail: `${sentence} Steps set to Default will fail.`,
      })
    },
  )

  test('the read is private to its server scope', () => {
    const other = { ...fixtureScope, targetId: 'b0000000-0000-4000-8000-00000000000b' }
    expect(agentReadinessKey(fixtureScope)).not.toEqual(agentReadinessKey(other))
    expect(agentReadinessKey(fixtureScope).at(-1)).toBe('agent-readiness')
  })
})
