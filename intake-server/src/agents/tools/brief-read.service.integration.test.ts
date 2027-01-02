import { settingsSave } from '@invimport/contracts/testing'
import { useSystemClock } from '#test/support/clocks.ts'
// A lot's estimate against the brief its lead last read, on PostgreSQL.
import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { sha256Hex } from '@invimport/test-kit'
import { formedBatch, photoWithNote } from '#test/support/lot-pipeline.ts'
import { running, inputOf } from '#test/support/stage-sessions.ts'
import { result, tools } from '#test/support/stage-outputs.ts'
import { MEDIA_INPUT_MAX_VERSIONS } from '@invimport/contracts/media'
import { confirmedEdit } from '#test/support/media-removal.ts'
import { grantMedia } from '#/media/grants.ts'
import { snapshotOf, edit } from '#test/support/batch-routes.ts'

useSystemClock()

const LED = 'led 0603 red'

/** A batch of the tray's photo and a bag's, with its lead running and Review able to change it. */
async function batchWithBag(t: Parameters<typeof formedBatch>[0], bagNote: string) {
  const batch = await formedBatch(t, {
    beforeExamine: async (fixture, batchId) => {
      await photoWithNote(fixture, batchId, 'Bag', bagNote)
    },
  })
  const { fixture, batchId } = batch
  const pool = fixture.db.pool
  await grantMedia(pool, fixture.api.name, 'api')
  const lead = await running(fixture, batch.leadAttempt)
  const photos = await pool.query<{
    evidence: string
    version: string
    note: string
    text: string
  }>(
    `SELECT v.evidence_id AS evidence, v.id AS version, n.id AS note, n.text
     FROM media_version v JOIN media_evidence e ON e.id=v.evidence_id
     JOIN media_evidence_note n ON n.evidence_id=e.id
     WHERE v.batch_id=$1 AND v.kind='original' ORDER BY e.label='Bag'`,
    [batchId],
  )
  const [tray, bag] = photos.rows
  const snapshot = await snapshotOf(fixture, batchId)
  const led = snapshot.lots.find((lot) => lot.label === LED)!
  const onTray = snapshot.evidence_observations.find(
    (item) => item.evidence_version_id === tray.version && item.lot_id === led.id,
  )!
  const note = { kind: 'note', note_id: tray.note, text_sha256: sha256Hex(tray.text) }
  const reading = { kind: 'evidence_observation', evidence_observation_id: onTray.id }

  /** The LED lot's facts, naming only the tray's photo, note and reading. */
  const publish = (quantity: object) =>
    result(
      tools(batch).propose(lead, {
        proposal: {
          schema_version: 'examine-facts/1',
          subject_id: led.id,
          summary: 'Red LEDs.',
          sources: [note],
          relies_on: {
            fields: ['quantity'],
            sources: [
              note,
              { kind: 'observation_set', lot_id: led.id, version: led.observation_set_version },
              { ...reading, revision: onTray.revision },
            ],
          },
          quantity,
        },
      }),
    )

  return {
    publish,
    count: (value: string) =>
      publish({ value, basis: 'Printed on the reel.', confidence: 'high', sources: [reading] }),
    estimate: async () => (await batch.lot(LED)).estimated_quantity,
    readBrief: async () => {
      const read = await result(tools(batch).read_batch(lead, {}))
      assert.strictEqual(read.ok, true, JSON.stringify(read))
    },
    forgetReads: () =>
      pool.query('DELETE FROM processing_brief_view WHERE attempt_id=$1', [batch.leadAttempt]),
    removeBag: () => remove(bag.evidence),
    correctBag: (text: string) => correct(bag.evidence, text),
    remove,
    correct,
    answerInWords: async (text: string) => {
      const asked = await result(
        tools(batch).ask(lead, {
          schema_version: 'bench-intake-question/2',
          subject_id: led.id,
          reason: 'The reel is part used.',
          fields: ['quantity'],
          title: 'How much is left',
          steps: [
            {
              id: 'left',
              prompt: 'How much of the reel is left?',
              assumption: 'The reel is full.',
              answer: { kind: 'text' },
            },
          ],
        }),
      )
      assert.strictEqual(asked.ok, true, JSON.stringify(asked))
      const answered = await fixture.http(`/batches/${batchId}/questions/${asked.id}/answers`, {
        schema_version: 'bench-intake-answer/2',
        expected_question_revision: '1',
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        attempt_id: batch.leadAttempt,
        input_sha256: (await inputOf(fixture, batch.leadAttempt)).digest,
        steps: [{ step_id: 'left', value: { kind: 'text', text } }],
      })
      assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    },
    addPhotos: async (count: number) => {
      const added: string[] = []
      while (added.length < count) {
        const label = `Later ${added.length}`
        added.push((await photoWithNote(fixture, batchId, label, 'LED 0603 red ×100')).evidence)
      }
      return added
    },
    noteBatch: async (text: string) =>
      edit(
        fixture,
        batchId,
        settingsSave(await snapshotOf(fixture, batchId), {
          title: snapshot.title,
          default_location: { mode: 'unset' },
          intent: {
            supplier: { absent: false, selection: { mode: 'unset' } },
            order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
            shared_tags: { manual: [], auto: false },
          },
          notes: { batch: text, order: null },
          drafts: [],
        }),
      ),
  }

  function remove(evidence: string) {
    return review({ kind: 'remove', evidence_ids: [evidence] })
  }

  function correct(evidence: string, text: string) {
    return review({ kind: 'evidence_note', evidence_id: evidence, text })
  }

  async function review(change: Parameters<typeof confirmedEdit>[4]['change']) {
    const media = await pool.query<{ revision: string }>(
      'SELECT revision::text FROM media_batch WHERE batch_id=$1',
      [batchId],
    )
    await confirmedEdit(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: media.rows[0].revision,
      change,
    })
  }
}

type Formed = Awaited<ReturnType<typeof batchWithBag>>

/** A count is refused, leaving the lot as it was, until the lead reads its brief again. */
async function refusedUntilRead(formed: Formed) {
  const before = await formed.estimate()

  const refused = await formed.count('600')

  assert.strictEqual(refused.error, 'stale', JSON.stringify(refused))
  assert.match(refused.message ?? '', /read your brief again/u)
  assert.strictEqual(await formed.estimate(), before)
  await formed.readBrief()
  const published = await formed.count('600')
  assert.strictEqual(published.ok, true, JSON.stringify(published))
  assert.strictEqual(await formed.estimate(), '600')
}

describe('brief-read', () => {
  test('a count read before one of the lot’s photos was removed is refused, though nothing cites it', async (t) => {
    const formed = await batchWithBag(t, 'LED 0603 red ×100')
    await formed.removeBag()

    await refusedUntilRead(formed)
  })

  test('a count read before one of the lot’s photo notes was corrected is refused, though nothing cites it', async (t) => {
    const formed = await batchWithBag(t, 'LED 0603 red ×100')
    await formed.correctBag('LED 0603 red ×10, not 100')

    // Facts that give no count change no estimate, so they need no new read.
    const why = 'The reel label is torn across the count.'
    const question = { prompt: 'How many are on the reel?', free_text: true }
    const undetermined = await formed.publish({ determined: false, why, question })
    assert.strictEqual(undetermined.ok, true, JSON.stringify(undetermined))
    await refusedUntilRead(formed)
  })

  test('a count read before the batch’s own note changed is refused, though nothing cites it', async (t) => {
    const formed = await batchWithBag(t, 'LED 0603 red ×100')
    await formed.noteBatch('Every reel here was half used')

    await refusedUntilRead(formed)
  })

  test('a count read before the operator answered about the lot in words is refused', async (t) => {
    const formed = await batchWithBag(t, 'LED 0603 red ×100')
    await formed.answerInWords('About half')

    await refusedUntilRead(formed)
  })

  test('a corrected photo note reaches the lead when the batch has outgrown the input limit', async (t) => {
    const formed = await batchWithBag(t, 'LED 0603 red ×100')
    await formed.addPhotos(MEDIA_INPUT_MAX_VERSIONS)
    await formed.readBrief()
    await formed.correctBag('LED 0603 red ×10, not 100')

    await refusedUntilRead(formed)
  })

  test('a count is refused when the only brief read is the sealed one, from before the lot formed', async (t) => {
    const formed = await batchWithBag(t, 'LED 0603 red ×100')
    await formed.forgetReads()

    await refusedUntilRead(formed)
  })

  test('a count is refused after a photo no lot has yet was corrected or removed', async (t) => {
    const formed = await batchWithBag(t, '10k resistor')
    const [later] = await formed.addPhotos(1)
    await formed.readBrief()
    await formed.correct(later, 'LED 0603 red ×10')
    await refusedUntilRead(formed)
    await formed.remove(later)

    const refused = await formed.count('700')

    assert.strictEqual(refused.error, 'stale', JSON.stringify(refused))
  })

  test('a count holds when only another lot’s photo note changed since the read', async (t) => {
    const formed = await batchWithBag(t, '10k resistor')
    await formed.correctBag('12k resistor')

    const published = await formed.count('600')

    assert.strictEqual(published.ok, true, JSON.stringify(published))
    assert.strictEqual(await formed.estimate(), '600')
  })
})
