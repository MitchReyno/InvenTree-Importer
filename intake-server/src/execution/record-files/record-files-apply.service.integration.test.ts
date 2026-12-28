import { assert, describe, expect, test, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { catalogueRunFixture, draftedRun } from '#test/support/catalogue-run.ts'
import type { GivenAnswer } from '#/execution/effects/create-answers.ts'
import { answerEffect } from '#test/support/create-answers.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fifthEffectsFixture, type FourthEffects } from '#test/support/fourth-effects.ts'
import { reserveWithFiles } from '#test/support/record-files-sent.ts'

useSystemClock()

/** One settled round of lot A's line, whose files are due. */
async function settled(t: TestContext, known: Parameters<typeof reserveWithFiles>[2] = {}) {
  const f = await fifthEffectsFixture()
  testCleanup(t).after(() => f.dispose())
  const run = await reserveWithFiles(f, {}, known)
  assert.strictEqual((await f.apply(run.runId)).state, 'settled_complete')
  return { f, ...run, uploads: () => uploads(f) }
}

const uploads = (f: FourthEffects) => f.requests('POST', '/api/attachment/')

/** Sets a fault once, before the first request of `kind`. */
const faultBefore = (f: FourthEffects, fault: string, kind: string) => {
  let set = false
  return async (at: string, of: string) => {
    if (!set && at === 'before_authorize' && of === kind) {
      set = true
      await f.fixture.fake.fault(fault)
    }
  }
}

describe('record-files-apply.service', () => {
  test('a second round’s gate accepts the first round’s file witnesses', async (t) => {
    const { f, send, reasons } = await settled(t)
    assert.deepEqual(await send(), { ended: 'sent' })
    assert.deepEqual(await reasons(), [['stockitem', null]])

    const next = await reserveWithFiles(f, { operations: [f.stock('b')] })

    assert.strictEqual((await f.apply(next.runId)).state, 'settled_complete')
    assert.deepEqual(await next.send(), { ended: 'sent' })
    assert.deepEqual(await next.reasons(), [['stockitem', null]])
  })

  test('every kind of record a round makes gets its file, which InvenTree gives back', async (t) => {
    const f = await catalogueRunFixture()
    testCleanup(t).after(() => f.dispose())
    const run = await reserveWithFiles(f, (await draftedRun(f)).fields)
    assert.strictEqual((await f.apply(run.runId)).state, 'settled_complete')

    assert.deepEqual(await run.send(), { ended: 'sent' })

    const reasons = await run.reasons()
    assert.sameMembers(
      reasons.map(([model]) => model),
      ['part', 'company', 'manufacturerpart', 'supplierpart', 'stockitem'],
    )
    assert.isTrue(reasons.every(([, reason]) => reason === null))
    assert.lengthOf(await uploads(f), 5)
  })

  test('a batch name with markup is sent as text and stored', async (t) => {
    const batch = { id: 'ab12cd34-0000-4000-8000-000000000001', name: '<b>Shed</b> & "co"\r\nX: y' }
    const { send, reasons, uploads } = await settled(t, { batch })

    await send()

    assert.deepEqual(await reasons(), [['stockitem', null]])
    const [upload] = await uploads()
    const comment = /name="comment"\r\n\r\n([^]*?)\r\n--/.exec(upload.body.toString('utf8'))![1]
    assert.include(comment, 'Shed')
    assert.notMatch(comment, /[<>\r\n]/)
  })

  test('an upload refused before it is stored waits to be tried again, and one is kept', async (t) => {
    const { f, send, reasons, uploads } = await settled(t)
    await f.fixture.fake.fault('attachment_refused_stockitem')
    assert.deepEqual(await send(), { ended: 'sent' })
    assert.deepEqual(await reasons(), [['stockitem', 'refused']])

    await f.fixture.fake.fault('')
    await send()

    assert.deepEqual(await reasons(), [['stockitem', null]])
    assert.lengthOf(await uploads(), 2)
  })

  for (const [name, fault, reason] of [
    ['refused after InvenTree stored it', 'attachment_refused_kept_stockitem', 'refused'],
    ['stored with its reply lost', 'attachment_drop_stockitem', 'not_known'],
  ] as const) {
    test(`a file ${name} is found, not sent again`, async () => {
      const f = await fifthEffectsFixture()
      try {
        const run = await reserveWithFiles(f)
        await f.apply(run.runId)
        await f.fixture.fake.fault(fault)
        await run.send()
        assert.deepEqual(await run.reasons(), [['stockitem', reason]])

        await f.fixture.fake.fault('')
        await run.send()

        assert.deepEqual(await run.reasons(), [['stockitem', null]])
        assert.lengthOf(await uploads(f), 1)
      } finally {
        await f.dispose()
      }
    })
  }

  for (const [answer, reason] of [
    ['unauthorized', 'not_allowed'],
    ['forbidden', 'not_allowed'],
    ['unavailable', 'not_sent'],
    ['lost', 'not_sent'],
    ['proxy_missing', 'not_sent'],
    ['unknown_route', 'not_sent'],
  ] as const) {
    test(`a record’s read answered ${answer} sends nothing`, async () => {
      const f = await fifthEffectsFixture()
      try {
        const run = await reserveWithFiles(f)
        await f.apply(run.runId)
        await f.fixture.fake.fault(`own_read_${answer}`)

        assert.deepEqual(await run.send(), { ended: 'sent' })

        assert.deepEqual(await run.reasons(), [['stockitem', reason]])
        assert.lengthOf(await uploads(f), 0)
      } finally {
        await f.dispose()
      }
    })
  }

  test('a deleted record gets no file, and is over', async (t) => {
    const { f, send, files, uploads } = await settled(t)
    const [{ pk }] = await f.fixture.fake.items()
    await f.fixture.fake.deleteItem(pk)

    const reads = async () => (await f.requests('GET', `/api/stock/${pk}/`)).length
    const before = await reads()

    await send()
    await send()

    const [{ state }] = await files()
    assert.deepInclude(state, { reason: 'record_deleted', over: true })
    assert.lengthOf(await uploads(), 0)
    assert.strictEqual(await reads(), before + 1)
  })

  for (const [name, at, before, after] of [
    ['the intent', 'intent_committed', 0, 1],
    ['the reply', 'response_received', 1, 1],
    ['the result', 'result_committed', 1, 1],
  ] as const) {
    test(`a child that dies after ${name} sends the file once`, async () => {
      const f = await fifthEffectsFixture()
      try {
        const run = await reserveWithFiles(f)
        await f.apply(run.runId)
        const died = run.send({
          checkpoint: async (phase, kind) => {
            if (phase === at && kind === 'upload') {
              throw new Error('child_died')
            }
          },
        })
        await expect(died).rejects.toThrow('child_died')
        assert.lengthOf(await uploads(f), before)

        await run.send()

        assert.deepEqual(await run.reasons(), [['stockitem', null]])
        assert.lengthOf(await uploads(f), after)
        const other = await reserveWithFiles(f, { operations: [f.stock('b')] })
        assert.strictEqual((await f.apply(other.runId)).state, 'settled_complete')
      } finally {
        await f.dispose()
      }
    })

    test('a stop between two files leaves the rest for the next request', async (t) => {
      const f = await fifthEffectsFixture()
      testCleanup(t).after(() => f.dispose())
      const run = await reserveWithFiles(f, { operations: [f.stock('a'), f.stock('b')] })
      await f.apply(run.runId)
      let done = 0
      const ended = await run.send({
        stopped: () => done > 0,
        checkpoint: async (phase, kind) => {
          done += Number(phase === 'result_committed' && kind === 'upload')
        },
      })
      assert.deepEqual(ended, { ended: 'gave_way' })

      assert.deepEqual(await run.send(), { ended: 'sent' })

      assert.deepEqual(await run.reasons(), [
        ['stockitem', null],
        ['stockitem', null],
      ])
      assert.lengthOf(await uploads(f), 2)
    })
  }

  test('an unsettled round has no files, and has them once it is resumed', async (t) => {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    const run = await reserveWithFiles(f, { operations: [f.stock('a', { tags: ['NOS'] })] })
    await f.fixture.fake.fault('stock_tags_deferred')
    assert.strictEqual((await f.apply(run.runId)).state, 'recovery_required')
    assert.deepEqual(await run.send(), { ended: 'not_settled' })
    assert.deepEqual(await run.files(), [])

    await f.fixture.fake.commitDeferredTags()
    await f.fixture.fake.fault('')
    const unknown = (await f.states(run.runId)).find(({ certainty }) => certainty === 'unknown')!
    const recoveryIds = [await f.recover(run.runId, unknown.operationKey, 'verify_effect')]
    assert.strictEqual((await f.apply(run.runId, { recoveryIds })).state, 'settled_complete')

    assert.deepEqual(await run.send(), { ended: 'sent' })
    assert.deepEqual(await run.reasons(), [['stockitem', null]])
  })

  test('a deployment that no longer is the plan’s sends nothing and changes nothing', async (t) => {
    const { f, runId, send, files, uploads } = await settled(t)
    const before = await f.states(runId)

    const ended = await send({ profile: { effectsCapability: 'owned-fake-effects/4' } })

    assert.deepEqual(ended, { ended: 'unavailable' })
    assert.deepEqual(await files(), [])
    assert.lengthOf(await uploads(), 0)
    assert.deepEqual(await f.states(runId), before)
  })

  test('a read-back that is refused is asked for again without another upload', async (t) => {
    const { f, send, reasons, uploads } = await settled(t)
    await send({ checkpoint: faultBefore(f, 'own_read_forbidden', 'read_back') })
    assert.deepEqual(await reasons(), [['stockitem', 'not_allowed']])

    await f.fixture.fake.fault('')
    await send()

    assert.deepEqual(await reasons(), [['stockitem', null]])
    assert.lengthOf(await uploads(), 1)
  })

  test('a round the operator answered for says so, and only a record that is its own gets a file', async (t) => {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    /** One round of a line whose create was lost, answered by `answers` in turn. */
    const answered = async (lot: 'a' | 'b', answers: (pk: string) => GivenAnswer[]) => {
      const run = await reserveWithFiles(f, { operations: [f.stock(lot)] })
      await f.fixture.fake.fault('drop_response')
      await f.apply(run.runId)
      await f.fixture.fake.fault('none')
      const made = (await f.fixture.fake.items()).at(-1)!.pk
      for (const answer of answers(made)) {
        await answerEffect(f, run.runId, f.capture[lot].id, answer)
      }
      assert.deepEqual(await run.send(), { ended: 'sent' })
      return { ...run, made }
    }

    const found = await answered('a', (pk) => [{ kind: 'name_record', remotePk: pk }])
    const [file] = await found.files()
    assert.deepInclude(file, { recordModel: 'stockitem', recordPk: found.made })
    const [upload] = await uploads(f)
    assert.include(upload!.body.toString('utf8'), '"named_by":"operator"')

    const none = await answered('b', (pk) => [
      { kind: 'settle_not_made', shownPks: [] },
      { kind: 'settle_not_made', shownPks: [pk] },
    ])
    assert.deepEqual(await none.files(), [])
    assert.lengthOf(await uploads(f), 1)
  })

  test('a record kept as it was found gets no file', async (t) => {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    const run = await reserveWithFiles(f)
    await f.fixture.fake.fault('drop_response')
    await f.apply(run.runId)
    await f.fixture.fake.fault('none')
    const [{ pk }] = await f.fixture.fake.items()
    await f.fixture.fake.takeFromItem(pk)
    for (const kind of ['name_record', 'keep_as_found'] as const) {
      await answerEffect(f, run.runId, f.capture.a.id, { kind, remotePk: pk })
    }

    assert.deepEqual(await run.send(), { ended: 'sent' })

    assert.deepEqual(await run.files(), [])
    assert.lengthOf(await uploads(f), 0)
  })
})
