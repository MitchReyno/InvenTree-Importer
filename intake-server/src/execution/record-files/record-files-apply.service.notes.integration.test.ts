import { assert, describe, expect, test } from 'vitest'
import type { GivenAnswer } from '#/execution/effects/create-answers.ts'
import { noteEffectKey } from '#/execution/effects/stock-steps.ts'
import { answerEffect } from '#test/support/create-answers.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fifthEffectsFixture } from '#test/support/fourth-effects.ts'
import { reserveWithFiles } from '#test/support/record-files-sent.ts'
import { selectFileBytes } from './record-files.repository.ts'

useSystemClock()

const NOTES = 'Leads < 5 mm\n\nBent & dull'

interface Document {
  record: { model: string; pk: string }
  changes: { kind: string; outcome: string; sent_at?: string; values: Record<string, unknown> }[]
  follows_sha256?: string
}

/** One round of a stock line with notes, and what its files say. */
async function notedRound() {
  const f = await fifthEffectsFixture()
  const { fake } = f.fixture
  const line = f.stock('a', { details: { batch: '9402', notes: NOTES } })
  const run = await reserveWithFiles(f, { operations: [line] })
  const key = noteEffectKey(f.capture.a.id)

  const files = async () =>
    Promise.all(
      (await run.files()).map(async ({ id, fileDigest, state }) => {
        const [{ fileBytes }] = await selectFileBytes(f.fixture.db.pool, id)
        const document = JSON.parse(fileBytes!.toString('utf8')) as Document
        const note = document.changes.find(({ kind }) => kind === 'stock_note')!
        return { document, note, digest: fileDigest.toString('hex'), reason: state.reason }
      }),
    )
  /** Applies the round with its note's reply lost, when no file may be sent yet. */
  const loseNote = async () => {
    await fake.fault('stock_note_lost')
    assert.strictEqual((await f.apply(run.runId)).state, 'recovery_required')
    await fake.fault('')
    assert.deepEqual(await run.send(), { ended: 'not_settled' })
    assert.deepEqual(await run.files(), [])
    return String((await fake.notes())[0]!.pk)
  }
  const answer = (given: GivenAnswer) => answerEffect(f, run.runId, key, given)
  return { f, fake, run, key, files, loseNote, answer }
}

type Noted = Awaited<ReturnType<typeof notedRound>>

/** How a note can end, and what its item's file then says of it. */
const ENDINGS: Record<string, (round: Noted) => Promise<object>> = {
  'was written': async ({ f, fake, run }) => {
    await f.apply(run.runId)
    return { outcome: 'written', pk: String((await fake.notes())[0]!.pk) }
  },
  'was refused': async ({ f, fake, run }) => {
    await fake.fault('reject_stock_note')
    await f.apply(run.runId)
    await fake.fault('')
    return { outcome: 'refused', fields: ['content'] }
  },
  'was found by the operator': async ({ loseNote, answer }) => {
    const pk = await loseNote()
    await answer({ kind: 'name_record', remotePk: pk })
    return { outcome: 'written', pk, named_by: 'operator' }
  },
  'was rewritten by someone and kept': async ({ fake, loseNote, answer }) => {
    const pk = await loseNote()
    await fake.editNote(pk, '<p>theirs</p>')
    await answer({ kind: 'name_record', remotePk: pk })
    await answer({ kind: 'keep_as_found', remotePk: pk })
    return { outcome: 'kept_as_found', pk }
  },
  'was deleted by someone': async ({ f, fake, run, key }) => {
    await fake.fault('stock_note_malformed')
    assert.strictEqual((await f.apply(run.runId)).state, 'recovery_required')
    await fake.fault('')
    await fake.deleteNote(String((await fake.notes())[0]!.pk))
    await f.apply(run.runId, { recoveryIds: [await f.recover(run.runId, key, 'verify_effect')] })
    return { outcome: 'stopped', reason: 'own_record_missing', may_have_been_sent: true }
  },
  'was said not to be made': async ({ loseNote, answer }) => {
    await loseNote()
    await answer({ kind: 'settle_not_made', shownPks: [] })
    return { outcome: 'not_made', said_by: 'operator' }
  },
}

describe('what a stock item’s file says of its notes', () => {
  for (const [name, end] of Object.entries(ENDINGS)) {
    test(`a note that ${name}`, async () => {
      const round = await notedRound()
      try {
        const ending = await end(round)

        assert.deepEqual(await round.run.send(), { ended: 'sent' })

        const [{ document, note, reason }, ...others] = await round.files()
        assert.isNull(reason)
        assert.lengthOf(others, 0)
        const [item] = await round.fake.items()
        assert.deepEqual(document.record, { model: 'stockitem', pk: item!.pk })
        const { sent_at: sentAt, ...told } = note
        assert.isString(sentAt)
        assert.deepEqual(told as object, {
          step: round.key,
          kind: 'stock_note',
          ...ending,
          values: { title: 'Import notes', text: NOTES },
        })
        const create = document.changes.find(({ kind }) => kind === 'create_stock')!
        assert.strictEqual(create.outcome, 'written')
        assert.strictEqual(create.values.batch, '9402')
        assert.notProperty(create.values, 'notes')
      } finally {
        await round.f.dispose()
      }
    })
  }

  test('a note sent by a later resume is told in a second file, which names the first', async () => {
    const { f, run, key, files } = await notedRound()
    try {
      let creates = 0
      const crash = async (phase: string, kind: string) => {
        // The run's creates are the item, its link and its note.
        if (phase === 'before_authorize' && kind === 'create' && ++creates === 3) {
          throw new Error('crash')
        }
      }
      await expect(f.apply(run.runId, { checkpoint: crash })).rejects.toThrow('crash')
      await run.send()
      const [first] = await files()
      assert.strictEqual(first!.note.outcome, 'not_sent')
      assert.notProperty(first!.note, 'sent_at')

      const recoveryIds = [await f.recover(run.runId, key, 'resume_effect')]
      assert.strictEqual((await f.apply(run.runId, { recoveryIds })).state, 'settled_complete')
      await run.send()

      const [, second, ...others] = await files()
      assert.lengthOf(others, 0)
      assert.strictEqual(second!.note.outcome, 'written')
      assert.strictEqual(second!.document.follows_sha256, first!.digest)
    } finally {
      await f.dispose()
    }
  })

  test('an item deleted before its note was sent gets no file', async () => {
    const { f, fake, run, key } = await notedRound()
    try {
      const remove = async (phase: string, kind: string) => {
        if (phase === 'before_authorize' && kind === 'read' && (await noteIsNext())) {
          await fake.deleteItem((await fake.items())[0]!.pk)
        }
      }
      const noteIsNext = async () => {
        const states = await f.states(run.runId)
        const items = await fake.items()
        return (
          items.length === 1 &&
          states.every(({ certainty, operationKey }) =>
            operationKey === key ? certainty === 'none' : certainty === 'confirmed',
          )
        )
      }
      assert.strictEqual(
        (await f.apply(run.runId, { checkpoint: remove })).state,
        'settled_incomplete',
      )
      assert.isTrue((await f.states(run.runId)).find((s) => s.operationKey === key)!.targetDeleted)

      assert.deepEqual(await run.send(), { ended: 'sent' })

      assert.deepEqual(await run.files(), [])
      assert.lengthOf(await fake.notes(), 0)
    } finally {
      await f.dispose()
    }
  })
})
