import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { roundNeed, type HandRecordCommandDto } from '@invimport/contracts'
import { useSystemClock } from '#test/support/clocks.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { ACCEPTED } from '#test/support/record-files-commands.ts'
import { refusedNoteRound } from '#test/support/refused-note-round.ts'
import { recordByHand } from './record-by-hand.service.ts'
import { manualRunSnapshot } from './runs.service.ts'

useSystemClock()

async function noteRound() {
  const round = await refusedNoteRound()
  const read = () =>
    manualRunSnapshot(round.client as unknown as PoolClient, round.config, RUN.runId)
  let sent = 0
  return {
    ...round,
    read,
    note: async () =>
      (await read()).supported_effects!.find(({ operation_key: key }) => key === round.noteKey)!,
    say: async (
      answer: HandRecordCommandDto['answer'],
      {
        key = `say-${(sent += 1)}`,
        ...changes
      }: Partial<HandRecordCommandDto> & { key?: string } = {},
    ) =>
      recordByHand(round.pool, round.config, {
        runId: RUN.runId,
        key,
        input: {
          expected_run_revision: (await read()).revision,
          effect_key: round.noteKey,
          answer,
          ...changes,
        },
      }),
  }
}

describe('record-by-hand.service', () => {
  test('a step said to be done stops asking until that is taken back, and stays unmade', async () => {
    const { answers, events, note, otherNoteKey, read, say } = await noteRound()
    assert.strictEqual(roundNeed(await read()), 'not_made')
    assert.deepEqual((await note()).hand_answers, ['done', 'nothing_to_do'])
    const before = events().length

    assert.deepEqual(await say('done'), ACCEPTED)

    assert.strictEqual(roundNeed(await read()), 'not_made', 'the other note still asks')
    await say('nothing_to_do', { effect_key: otherNoteKey })
    assert.isNull(roundNeed(await read()))
    const answered = await note()
    assert.strictEqual(answered.hand_record?.answer, 'done')
    assert.notProperty(answered, 'hand_answers')
    assert.deepInclude(answered, { certainty: 'none', rejected: true })
    assert.lengthOf(events(), before + 2)

    await say(null)
    assert.strictEqual(roundNeed(await read()), 'not_made')
    assert.deepEqual((await note()).hand_answers, ['done', 'nothing_to_do'])
    await say('nothing_to_do')
    assert.deepEqual(
      answers
        .filter(({ change_key: key }) => key !== otherNoteKey)
        .map(({ sequence, answer, actor_id: actor }) => [sequence, answer, actor]),
      [
        ['1', 'done', RUN.actorId],
        ['2', null, RUN.actorId],
        ['3', 'nothing_to_do', RUN.actorId],
      ],
    )
  })

  test('the same request again changes nothing', async () => {
    const { answers, say } = await noteRound()
    await say('done', { key: 'once' })
    assert.deepEqual(await say('done', { key: 'once' }), ACCEPTED)
    assert.lengthOf(answers, 1)
  })

  test('is refused on another revision, when not offered, or with nothing to take back', async () => {
    const { answers, plan, say } = await noteRound()
    const added = plan.operations[0]!.operationKey

    await expect(say('done', { expected_run_revision: '999' })).rejects.toMatchObject({
      code: 'revision_conflict',
    })
    await expect(say(null)).rejects.toMatchObject({ code: 'hand_record_not_found' })
    for (const effect_key of [added, RUN.runId]) {
      await expect(say('done', { effect_key })).rejects.toMatchObject({
        code: 'hand_answer_not_offered',
      })
    }
    assert.isEmpty(answers)
    await say('done')
    await expect(say('nothing_to_do')).rejects.toMatchObject({ code: 'hand_answer_not_offered' })
  })
})
