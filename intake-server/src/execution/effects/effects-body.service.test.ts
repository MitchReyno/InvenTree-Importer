import { assert, describe, expect, test } from 'vitest'
import { REUSED_PART, everyEffectPlan } from '#test/support/effects-run-plan.ts'
import { fakeJournal, RUN, type Journalled } from '#test/support/fake-supported-journal.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import { confirmedPartPk } from './effects-body.service.ts'

describe('effects-body', () => {
  const { plan, keys } = everyEffectPlan()
  const [created, reused] = plan.parts
  const PART = '900'

  const partGone = (pk: string) => ({
    request: { kind: 'get_part', pk },
    body: caseNamed('part_read_deleted').response.body,
  })

  const createdPart = {
    intentId: '00000000-0000-4000-8000-000000000901',
    operationKey: keys.createPart,
    certainty: 'confirmed' as const,
    remotePks: [PART],
    reply: { status: 201, body: { pk: 900 } },
  }

  function partFor(subjectId: string, journalled: Journalled) {
    return confirmedPartPk(fakeJournal(journalled).pool, RUN, plan, subjectId)
  }

  test('a reused Part is written to until this run proves it deleted', async () => {
    assert.strictEqual(await partFor(reused.subjectId, {}), REUSED_PART)
    const otherGone = { missing: [partGone(PART)] }
    assert.strictEqual(await partFor(reused.subjectId, otherGone), REUSED_PART)
    assert.strictEqual(await partFor(reused.subjectId, { missing: [partGone(REUSED_PART)] }), null)
  })

  test('a created Part is written to once confirmed, until this run proves it deleted', async () => {
    assert.strictEqual(await partFor(created.subjectId, {}), null)
    const creates = [createdPart]
    assert.strictEqual(await partFor(created.subjectId, { creates }), PART)
    assert.strictEqual(
      await partFor(created.subjectId, { creates, missing: [partGone(PART)] }),
      null,
    )
  })

  test('a subject the plan has no Part for is refused', async () => {
    await expect(partFor(keys.link, {})).rejects.toThrow('part_binding_missing')
  })
})
