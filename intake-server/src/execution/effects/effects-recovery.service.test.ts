import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { createdPartWrite, everyEffectPlan } from '#test/support/effects-run-plan.ts'
import { fakeJournal, RUN, type SelectedRecovery } from '#test/support/fake-supported-journal.ts'
import { supportedStates } from './effects-state.service.ts'
import { selectedChoices, supportedVerificationOnly } from './effects-recovery.service.ts'
import { resumable } from './state-rules.ts'

// The fake journal holds no link; `runner.service.integration.test.ts` selects a link's own
// recoveries on a real one, and `step-recovery.test.ts` has the rule.
describe('effects-recovery', () => {
  const run = everyEffectPlan()
  const { plan, keys } = run
  /** The created Part, checked again. */
  const CHECK: SelectedRecovery = {
    id: '00000000-0000-4000-8000-000000000901',
    operationKey: keys.createPart,
    kind: 'verify_effect',
  }
  /** The location, never sent. */
  const RESUME: SelectedRecovery = {
    id: '00000000-0000-4000-8000-000000000902',
    operationKey: keys.createLocation,
    kind: 'resume_effect',
  }

  /**
   * A run cancelled before it started, whose Part create alone was then resumed and confirmed, and
   * from which the operator later chose the check and the resume, each its own dispatch.
   */
  async function partCreated() {
    const { pool, queries, unknown } = fakeJournal(plan, {
      sent: [await createdPartWrite(run)],
      recoveries: [CHECK, RESUME],
    })
    return { client: pool as unknown as PoolClient, queries, unknown }
  }

  test('the run offers the check and the resume these tests select', async () => {
    const { client } = await partCreated()
    const states = await supportedStates(client, RUN, plan)
    const stateOf = (key: string) => states.find((state) => state.operationKey === key)!
    const checked = stateOf(CHECK.operationKey)
    assert.deepEqual([checked.certainty, checked.remotePks.length], ['confirmed', 1])
    assert.ok(resumable(stateOf(RESUME.operationKey)))
  })

  test('a start and a resume are not step choices, and no state is read to tell', async () => {
    const { client, queries, unknown } = await partCreated()
    assert.strictEqual(await selectedChoices(client, RUN, plan, []), 'other')
    assert.strictEqual(queries.length, 0)
    assert.strictEqual(await selectedChoices(client, RUN, plan, [RESUME.id]), 'other')
    assert.strictEqual(queries.length, 1)
    assert.match(queries[0].text, /from "executor_supported_recovery"/)
    assert.deepEqual(unknown, [])
  })

  test('only a check is verification only', async () => {
    const { client } = await partCreated()
    assert.ok(await supportedVerificationOnly(client, RUN, [CHECK.id]))
    assert.ok(!(await supportedVerificationOnly(client, RUN, [RESUME.id])))
    assert.ok(!(await supportedVerificationOnly(client, RUN, [])))
  })
})
