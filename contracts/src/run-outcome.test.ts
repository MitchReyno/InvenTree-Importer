import { expect, test } from 'vitest'
import type { ManualRunDto } from './manual.ts'
import { recoverable } from './run-outcome.ts'

type Run = Parameters<typeof recoverable>[0]
type Effect = NonNullable<ManualRunDto['supported_effects']>[number]
type Attachment = NonNullable<ManualRunDto['attachments']>[number]

const stopped = (extra: Partial<Run> = {}): Run => ({
  state: 'settled_incomplete',
  operations: [],
  ...extra,
})
const effect = (extra: Partial<Effect>) =>
  stopped({
    supported_effects: [{ recovery_action: null, verification: null, ...extra } as Effect],
  })
const attachment = (extra: Partial<Attachment>) =>
  stopped({ attachments: [{ recovery_action: null, verification: null, ...extra } as Attachment] })
const line = (recovery_allowed: boolean) =>
  stopped({ operations: [{ recovery_allowed } as ManualRunDto['operations'][number]] })

test.each<[string, Run, boolean]>([
  ['a run with nothing to offer', stopped(), false],
  ['a run that needs checking', stopped({ state: 'recovery_required' }), true],
  ['a refused change', effect({ rejected: true }), false],
  ['a change stopped by a conflict', effect({ conflict: 'existing_value_changed' }), false],
  ['a step to resume', effect({ recovery_action: 'resume_effect' }), true],
  ['an optional check', effect({ recovery_action: 'verify_effect' }), false],
  [
    'a check that found the record changed',
    effect({ recovery_action: 'verify_effect', verification: 'missing_or_changed' }),
    true,
  ],
  [
    'a check that couldn’t read the record',
    effect({ recovery_action: 'verify_effect', verification: 'unavailable' }),
    true,
  ],
  ['a line to resume', line(true), true],
  ['a line that is over', line(false), false],
  ['an upload to repair', attachment({ recovery_action: 'repair_attachment' }), true],
  ['an upload’s optional check', attachment({ recovery_action: 'verify_attachment' }), false],
  [
    'an upload found changed',
    attachment({ recovery_action: 'verify_attachment', verification: 'missing_or_changed' }),
    true,
  ],
])('%s: recoverable %s', (_case, run, expected) => {
  expect(recoverable(run)).toBe(expected)
})
