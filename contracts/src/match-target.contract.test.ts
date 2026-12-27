import { assert, test } from 'vitest'
import { targetAgrees, type DecidedTarget, type ResolvedTarget } from './match-target.ts'

test('a lot’s resolved target agrees with its Match outcome by one rule', () => {
  const existing = (pk: string): ResolvedTarget => ({ kind: 'existing', pk })
  const prior = (pk: string): ResolvedTarget => ({ kind: 'prior', pk })
  const fresh: ResolvedTarget = { kind: 'new' }
  const decided = (pk: string): DecidedTarget => ({ kind: 'existing', pk })
  const newPart = (...declined: string[]): DecidedTarget => ({ kind: 'new_part', declined })
  const cases: [string, DecidedTarget, ResolvedTarget, boolean][] = [
    ['decided Part chosen in Capture', decided('144'), existing('144'), true],
    ['decided Part an earlier run created', decided('144'), prior('144'), true],
    ['another Part in Capture', decided('144'), existing('145'), false],
    ['decided Part, a new one planned', decided('144'), fresh, false],
    ['New Part, a new one planned', newPart('144'), fresh, true],
    ['New Part, a later round of the draft', newPart('99'), prior('144'), true],
    ['New Part against the earlier run’s Part it declined', newPart('144'), prior('144'), false],
    ['New Part against a Part in Capture', newPart(), existing('144'), false],
    ['clear verdict, a new Part', { kind: 'clear' }, fresh, true],
    ['clear verdict, a later round of the draft', { kind: 'clear' }, prior('144'), true],
    ['clear verdict against a Part in Capture', { kind: 'clear' }, existing('144'), false],
  ]
  for (const [name, decision, resolved, agrees] of cases) {
    assert.strictEqual(targetAgrees(decision, resolved), agrees, name)
  }
})
