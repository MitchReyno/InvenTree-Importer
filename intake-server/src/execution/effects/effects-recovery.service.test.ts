import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { everyEffectPlan } from '#test/support/effects-run-plan.ts'
import { fakeJournal, RUN, type SelectedRecovery } from '#test/support/fake-supported-journal.ts'
import { selectedLinks, supportedVerificationOnly } from './effects-recovery.service.ts'

// The fake journal holds no link; `runner.service.integration.test.ts` selects a link's own
// recoveries on a real one, and `link-recovery.test.ts` has the rule.
describe('effects-recovery', () => {
  const { plan, keys } = everyEffectPlan()
  const RESUME: SelectedRecovery = {
    id: '00000000-0000-4000-8000-000000000901',
    operationKey: keys.createPart,
    kind: 'resume_effect',
  }
  /** Selected from another table, such as an earlier executor's attachment. */
  const ELSEWHERE = '00000000-0000-4000-8000-000000000902'

  async function links(ids: string[]) {
    const { pool, unknown } = fakeJournal(plan, { recoveries: [RESUME] })
    const selection = await selectedLinks(pool as unknown as PoolClient, RUN, plan, ids)
    assert.deepEqual(unknown, [])
    return selection
  }

  test('a start, a resume and a selection of another kind are not link recoveries', async () => {
    assert.strictEqual(await links([]), 'other')
    assert.strictEqual(await links([RESUME.id]), 'other')
    assert.strictEqual(await links([RESUME.id, ELSEWHERE]), 'other')
  })

  test('only a selection of nothing but checks is verification only', async () => {
    const check: SelectedRecovery = { ...RESUME, id: ELSEWHERE, kind: 'verify_effect' }
    const { pool } = fakeJournal(plan, { recoveries: [RESUME, check] })
    const client = pool as unknown as PoolClient
    assert.ok(await supportedVerificationOnly(client, RUN, [check.id]))
    assert.ok(!(await supportedVerificationOnly(client, RUN, [check.id, RESUME.id])))
    assert.ok(!(await supportedVerificationOnly(client, RUN, [])))
  })
})
