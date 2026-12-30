import type { BatchRecordsDto, RecordConfirmChangeDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { edit, setAutoTags, snapshotOf } from '#test/support/batch-routes.ts'
import { researchSession } from '#test/support/catalogue-lookups.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { records } from '#test/support/records-proposed.ts'
import { citations, researchOutput, result } from '#test/support/stage-outputs.ts'
import { inputOf } from '#test/support/stage-sessions.ts'

useSystemClock()

describe('the tags Research suggested, in Records', () => {
  const ofLot = ({ records: all }: BatchRecordsDto, lotId: string) =>
    all.find(({ type, lot_ids }) => type === 'part' && lot_ids.includes(lotId))!
  const suggested = (record: ReturnType<typeof ofLot>) =>
    (record.proposed_values ?? []).filter(({ field }) => field === 'tag')
  const names = (record: ReturnType<typeof ofLot>) => suggested(record).map(({ value }) => value)

  test('one is on the Part only once the operator adds it, and the rest stay offered', async (t) => {
    const batch = await formedBatch(t, { autoTags: true })
    const { fixture, batchId } = batch
    const { look, lookTags, session, token, attemptId, lot } = await researchSession(batch)
    const read = await look({ kind: 'category', pk: '34' })
    await lookTags({})
    const { manifest } = await inputOf(fixture, attemptId)
    const said = { sources: [citations(manifest).note], confidence: 'high' }
    const proposed = await result(
      session.propose(token, {
        proposal: researchOutput(lot.id, manifest, {
          name: { text: 'Memory module', ...said },
          category: {
            choice: 'existing',
            reference: read.vocabulary!.entries[0]!.reference,
            reason: 'It holds memory modules.',
            ...said,
          },
          tags: [
            { name: 'Surface mount', ...said },
            { name: 'Retro', ...said },
          ],
        }),
      }),
    )
    assert.strictEqual(proposed.ok, true, JSON.stringify(proposed))

    // Starting the Part from Research's other values takes no tag.
    const unstarted = ofLot(await records(fixture, batchId), lot.id)
    assert.deepEqual(names(unstarted), ['Surface mount', 'Retro'])
    assert.isTrue(suggested(unstarted).every(({ confirm }) => confirm === null))
    await edit(fixture, batchId, unstarted.confirm_all as RecordConfirmChangeDto)

    const started = ofLot(await records(fixture, batchId), lot.id)
    assert.deepEqual(
      suggested(started).map(({ value, tag_check }) => [value, tag_check]),
      [
        ['Surface mount', 'name_exists'],
        ['Retro', 'checked'],
      ],
    )
    const partTags = async () =>
      (await snapshotOf(fixture, batchId)).parts.flatMap(({ choice }) =>
        choice.mode === 'create' && choice.spec.name === 'Memory module' ? choice.spec.tags : [],
      )
    assert.deepEqual(await partTags(), [])

    await edit(fixture, batchId, suggested(started)[0]!.confirm!)
    assert.deepEqual(await partTags(), ['Surface mount'])
    const added = ofLot(await records(fixture, batchId), lot.id)
    assert.deepEqual(names(added), ['Retro'])
    assert.deepInclude(added.fields.find(({ name }) => name === 'tags')?.origin, {
      kind: 'step',
      step: 'research',
      proposal_id: proposed.id,
    })

    await setAutoTags(fixture, batchId, false)
    assert.isEmpty(names(ofLot(await records(fixture, batchId), lot.id)))
    assert.deepEqual(await partTags(), ['Surface mount'])
  })
})
