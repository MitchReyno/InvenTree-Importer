import { assert, describe, expect, test } from 'vitest'
import {
  CREATED_PART,
  REUSED_PART,
  createdPartWrite,
  everyEffectPlan,
} from '#test/support/effects-run-plan.ts'
import {
  fakeJournal,
  RUN,
  type Journalled,
  type MissingRead,
} from '#test/support/fake-supported-journal.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import { confirmedPartPk } from './effects-body.service.ts'

describe('effects-body', () => {
  const run = everyEffectPlan()
  const { plan, keys } = run
  const [created, reused] = plan.parts

  /** The read before a write to the Part, which found it deleted. */
  const partGone = (operationKey: string, pk: string): MissingRead => ({
    operationKey,
    kind: 'read',
    request: { kind: 'get_part', pk },
    body: caseNamed('part_read_deleted').response.body,
  })
  const createdGone = partGone(keys.createdImage, CREATED_PART)
  const reusedGone = partGone(keys.reusedAttachment, REUSED_PART)

  function partFor(subjectId: string, journalled: Journalled) {
    return confirmedPartPk(fakeJournal(plan, journalled).pool, RUN, plan, subjectId)
  }

  test('a reused Part is written to until this run proves it deleted', async () => {
    const sent = [await createdPartWrite(run)]
    assert.strictEqual(await partFor(reused.subjectId, {}), REUSED_PART)
    assert.strictEqual(
      await partFor(reused.subjectId, { sent, missing: [createdGone] }),
      REUSED_PART,
    )
    assert.strictEqual(await partFor(reused.subjectId, { missing: [reusedGone] }), null)
  })

  test('a created Part is written to once confirmed, until this run proves it deleted', async () => {
    const sent = [await createdPartWrite(run)]
    assert.strictEqual(await partFor(created.subjectId, {}), null)
    assert.strictEqual(await partFor(created.subjectId, { sent }), CREATED_PART)
    assert.strictEqual(await partFor(created.subjectId, { sent, missing: [createdGone] }), null)
  })

  test('a subject the plan has no Part for is refused', async () => {
    await expect(partFor(keys.link, {})).rejects.toThrow('part_binding_missing')
  })
})
