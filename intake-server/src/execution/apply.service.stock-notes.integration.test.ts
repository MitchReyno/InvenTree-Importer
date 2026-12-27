import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { noteEffectKey } from '#/execution/effects/stock-steps.ts'
import { FAKE_WRITER_TOKEN } from '#test/fixtures/inventree-1.5.0-tokens.ts'
import { answerEffect } from '#test/support/create-answers.ts'
import { fifthEffectsFixture } from '#test/support/fourth-effects.ts'
import { assertModelled } from '#test/support/part-effects.ts'

useSystemClock()

describe('apply.service stock notes', () => {
  const NOTES = 'Quantity is approximate.\n\nLeads < 5 mm & bent'
  const HTML = '<p>Quantity is approximate.</p><p>Leads &lt; 5 mm &amp; bent</p>'

  /** One reserved run of a stock line with notes. */
  async function noted(t: TestContext, notes = NOTES) {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    const { runId } = await f.reserve({ operations: [f.stock('a', { details: { notes } })] })
    const key = noteEffectKey(f.capture.a.id)
    const state = async (of = key) =>
      (await f.states(runId)).find((each) => each.operationKey === of)!
    const sent = async () =>
      (await f.requests('POST', '/api/note/')).map(
        ({ body }) => JSON.parse(body.toString('utf8')) as Record<string, unknown>,
      )
    /** However the note ends, its item keeps its own result and nothing sends the note again. */
    async function assertOver(expected: Partial<SupportedState>) {
      assert.deepInclude(await state(), expected)
      assert.strictEqual((await state(f.capture.a.id)).certainty, 'confirmed')
      await f.apply(runId)
      assert.lengthOf(await sent(), 1)
      await assertModelled(f, runId)
    }
    return { f, runId, key, state, sent, assertOver }
  }

  test('the item is created without its notes, and one note then shows them', async (t) => {
    const { f, runId, sent, assertOver } = await noted(t)

    assert.strictEqual((await f.apply(runId)).state, 'settled_complete')

    const [create] = await f.requests('POST', '/api/stock/')
    assert.notProperty(JSON.parse(create!.body.toString('utf8')), 'notes')
    const [item] = await f.fixture.fake.items()
    const note = { model_id: Number(item!.pk), title: 'Import notes', content: HTML }
    assert.deepEqual(await sent(), [{ model_type: 'stockitem', ...note }])
    const [stored, ...others] = await f.fixture.fake.notes()
    assert.deepInclude(stored, note)
    assert.lengthOf(others, 0)
    await assertOver({ certainty: 'confirmed', remotePks: [String(stored!.pk)] })
  })

  test('the longest notes are retained and sent whole', async (t) => {
    // Four bytes each, so the operation and its request pass 16 KiB.
    const long = '😀'.repeat(8192)
    const { f, runId, sent } = await noted(t, `Quantity is approximate.\n\n${long}`)

    assert.strictEqual((await f.apply(runId)).state, 'settled_complete')
    assert.strictEqual((await sent())[0]!.content, `<p>Quantity is approximate.</p><p>${long}</p>`)
  })

  test('a refused note names its field and is never sent again', async (t) => {
    const { f, runId, assertOver } = await noted(t)
    await f.fixture.fake.fault('reject_stock_note')

    assert.strictEqual((await f.apply(runId)).state, 'settled_incomplete')

    await f.fixture.fake.fault('')
    await assertOver({ certainty: 'none', rejected: true, refusedFields: ['content'] })
  })

  /** A run whose note was sent and whose reply was lost. */
  async function lostNote(t: TestContext) {
    const run = await noted(t)
    await run.f.fixture.fake.fault('stock_note_lost')
    assert.strictEqual((await run.f.apply(run.runId)).state, 'recovery_required')
    await run.f.fixture.fake.fault('')
    assert.deepInclude(await run.state(), { certainty: 'unknown', remotePks: [] })
    const [stored] = await run.f.fixture.fake.notes()
    return { ...run, pk: String(stored!.pk) }
  }

  test('a note whose reply was lost is confirmed once the operator names it', async (t) => {
    const { f, runId, key, pk, assertOver } = await lostNote(t)

    const result = await answerEffect(f, runId, key, { kind: 'name_record', remotePk: pk })

    assert.strictEqual(result.state, 'settled_complete')
    await assertOver({ certainty: 'confirmed', remotePks: [pk] })
    assert.lengthOf(await f.fixture.fake.notes(), 1)
  })

  test('a named note that someone rewrote is kept only when the operator says so', async (t) => {
    const { f, runId, key, pk, state, assertOver } = await lostNote(t)
    await f.fixture.fake.editNote(pk, '<p>theirs</p>')

    await answerEffect(f, runId, key, { kind: 'name_record', remotePk: pk })

    const found = await state()
    assert.strictEqual(found.certainty, 'unknown')
    assert.deepInclude(found.answerFacts!.check, { found: 'differs', fields: ['content'] })
    await answerEffect(f, runId, key, { kind: 'keep_as_found', remotePk: pk })
    await assertOver({ certainty: 'none', conflict: 'record_kept_as_found' })
  })

  test('a note on another item is not taken for this one', async (t) => {
    const { f, runId, key, state } = await lostNote(t)
    const other = await fetch(`${f.fixture.fake.origin}/api/note/`, {
      method: 'POST',
      headers: {
        authorization: `Token ${FAKE_WRITER_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model_type: 'stockitem',
        model_id: 1,
        title: 'Import notes',
        content: HTML,
      }),
    })
    const { pk } = (await other.json()) as { pk: number }

    await answerEffect(f, runId, key, { kind: 'name_record', remotePk: String(pk) })

    const found = await state()
    assert.strictEqual(found.certainty, 'unknown')
    assert.include(found.answerFacts!.check!.fields, 'model_id')
  })

  test('a note resumed after its item was deleted is ruled out, not sent', async (t) => {
    const { f, runId, key, state, sent } = await noted(t)
    let creates = 0
    const crash = async (phase: string, kind: string) => {
      // The run's creates are the item, its link and its note.
      if (phase === 'before_authorize' && kind === 'create' && ++creates === 3) {
        throw new Error('crash')
      }
    }
    await expect(f.apply(runId, { checkpoint: crash })).rejects.toThrow('crash')
    const [item] = await f.fixture.fake.items()
    await f.fixture.fake.deleteItem(item!.pk)

    const recoveryIds = [await f.recover(runId, key, 'resume_effect')]
    assert.strictEqual((await f.apply(runId, { recoveryIds })).state, 'settled_incomplete')

    assert.deepInclude(await state(), { certainty: 'none', conflict: null, targetDeleted: true })
    assert.strictEqual((await state(f.capture.a.id)).recordDeleted, true)
    assert.deepEqual(await sent(), [])
    await expect(f.recover(runId, key, 'resume_effect')).rejects.toThrow()
    await assertModelled(f, runId)
  })

  test('a lost note goes with its item, so naming it finds nothing', async (t) => {
    const { f, runId, key, pk, state } = await lostNote(t)
    const [item] = await f.fixture.fake.items()
    await f.fixture.fake.deleteItem(item!.pk)

    await answerEffect(f, runId, key, { kind: 'name_record', remotePk: pk })

    const found = await state()
    assert.strictEqual(found.certainty, 'unknown')
    assert.strictEqual(found.answerFacts!.check!.found, 'missing')
    await answerEffect(f, runId, key, { kind: 'settle_not_made', shownPks: [] })
    assert.strictEqual((await state()).conflict, 'create_not_made')
  })

  test('a note that never arrived settles as not made', async (t) => {
    const { f, runId, key, pk, assertOver } = await lostNote(t)
    await f.fixture.fake.deleteNote(pk)
    const none = { kind: 'settle_not_made', shownPks: [] } as const
    await expect(f.recover(runId, key, none)).rejects.toThrow('effect_answer_not_offered')

    const result = await answerEffect(f, runId, key, none)

    assert.strictEqual(result.state, 'settled_incomplete')
    await assertOver({ certainty: 'none', conflict: 'create_not_made' })
  })
})
