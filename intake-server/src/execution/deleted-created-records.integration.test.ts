import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test } from 'vitest'
import {
  CREATE_KINDS,
  createdPartPlan,
  PARENT_LOCATION,
  deleteCreated,
  MISREAD,
  STOCK_DETAILS,
  type CreateKind,
} from '#test/support/created-part.ts'
import {
  assertNeverSent,
  laterRun,
  offer,
  partEffectsFixture,
  UNPROVING_OWN_READS,
  verify,
  writes,
  type PartEffects,
  type PartEffectsVersion,
} from '#test/support/part-effects.ts'
import { stateOf } from '#test/support/fourth-effects-runs.ts'

useSystemClock()

describe('deleted-created-records', () => {
  const VERSIONS: readonly PartEffectsVersion[] = [3, 4, 5]
  const ON_NEW_PART = ['parameter', 'manufacturer', 'supplier'] as const
  type Planned = Awaited<ReturnType<typeof createdPartPlan>>

  function keyOf(made: Planned, kind: CreateKind) {
    return {
      create_location: made.locationKey,
      create_company: made.companyKey,
      create_part: made.createKey,
      parameter: made.parameterKey,
      manufacturer: made.manufacturerKey,
      supplier: made.supplierKey,
      create_stock: made.stockKey,
    }[kind]
  }

  /** A run that makes one of each record, and what each made. */
  async function everyCreate(f: PartEffects, version: PartEffectsVersion) {
    const details = version === 5 ? STOCK_DETAILS : undefined
    const plan = { files: 'none', companies: true, records: true, details } as const
    const made = await createdPartPlan(f, plan)
    const { runId } = await f.reserve(made.fields)
    const state = (kind: CreateKind) => stateOf(f, runId, keyOf(made, kind))
    const pkOf = async (kind: CreateKind) => (await state(kind)).remotePks[0]
    return { made, runId, state, pkOf }
  }

  type Run = Awaited<ReturnType<typeof everyCreate>>

  /** Deletes what `victim` made once it is confirmed, before the run's next request. */
  async function applyDeletingAfter(
    f: PartEffects,
    run: Run,
    last: CreateKind,
    victim: CreateKind,
  ) {
    let deleted = false
    const result = await f.apply(run.runId, {
      checkpoint: async (phase) => {
        if (!deleted && phase === 'before_authorize') {
          if ((await run.state(last)).certainty === 'confirmed') {
            deleted = true
            await deleteCreated(f, victim, await run.pkOf(victim))
          }
        }
      },
    })
    assert.ok(deleted)
    return result
  }

  /** Deletes what `victim` made after `kind`'s last read and before its create is sent. */
  async function applyDeletingBeforeSend(
    f: PartEffects,
    run: Run,
    kind: CreateKind,
    victim: CreateKind,
  ) {
    let deleted = false
    const result = await f.apply(run.runId, {
      checkpoint: async (phase, request, intentId) => {
        if (phase === 'intent_committed' && request === 'create') {
          if ((await run.state(kind)).createIntentId === intentId) {
            deleted = true
            await deleteCreated(f, victim, await run.pkOf(victim))
          }
        }
      },
    })
    assert.ok(deleted)
    return result
  }

  /** The run with `kind`'s create answered with its PK alone, so it is unknown and can be checked. */
  async function unknownCreate(f: PartEffects, version: PartEffectsVersion, kind: CreateKind) {
    const run = await everyCreate(f, version)
    await f.apply(run.runId, {
      checkpoint: async (phase, request, intentId) => {
        if (phase === 'intent_committed' && request === 'create') {
          const own = (await run.state(kind)).createIntentId === intentId
          await f.fixture.fake.fault(own ? MISREAD[kind] : 'none')
        }
      },
    })
    await f.fixture.fake.fault('none')
    const state = await run.state(kind)
    assert.deepEqual([state.certainty, state.remotePks.length], ['unknown', 1])
    return run
  }

  const after = (kind: CreateKind) => CREATE_KINDS.slice(CREATE_KINDS.indexOf(kind) + 1)
  const before = (kind: CreateKind) => CREATE_KINDS[CREATE_KINDS.indexOf(kind) - 1]

  for (const version of VERSIONS) {
    test(
      `a /${version} location is not sent, nor stock for it, once its parent was deleted`,
      { timeout: 120000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const run = await everyCreate(f, version)
          await f.fixture.fake.deleteOwnRecord('location', PARENT_LOCATION)

          assert.strictEqual((await f.apply(run.runId)).state, 'settled_incomplete')

          assert.lengthOf(await writes(f), 0)
          await assertNeverSent(f, run.runId, run.made.locationKey)
          await assertNeverSent(f, run.runId, run.made.stockKey)
          const open = await offer(f, run.runId, run.made.createKey)
          assert.strictEqual(open.recovery_action, 'resume_effect')
          await laterRun(f)
        } finally {
          await f.dispose()
        }
      },
    )

    for (const kind of ON_NEW_PART) {
      test(
        `a /${version} ${kind} is not sent once its new Part was deleted`,
        { timeout: 120000 },
        async () => {
          const f = await partEffectsFixture(version)
          try {
            const run = await everyCreate(f, version)

            const result = await applyDeletingAfter(f, run, before(kind), 'create_part')

            const sent = (await writes(f)).length
            assert.strictEqual(sent, CREATE_KINDS.indexOf(kind), 'nothing after the deletion')
            assert.strictEqual(result.state, 'settled_incomplete')
            for (const unsent of [kind, ...after(kind)]) {
              await assertNeverSent(f, run.runId, keyOf(run.made, unsent))
            }
            const part = await run.state('create_part')
            assert.deepEqual([part.certainty, part.recordDeleted], ['confirmed', true])
            await laterRun(f)
          } finally {
            await f.dispose()
          }
        },
      )
    }

    test(
      `a /${version} parameter whose Part goes between its check and its create is kept on none`,
      { timeout: 120000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const run = await everyCreate(f, version)
          const result = await applyDeletingBeforeSend(f, run, 'parameter', 'create_part')

          assert.strictEqual(result.state, 'settled_incomplete')
          const parameter = await run.state('parameter')
          assert.deepEqual([parameter.certainty, parameter.parentDeleted], ['confirmed', true])
          const shown = await offer(f, run.runId, run.made.parameterKey)
          assert.strictEqual(shown.parent_deleted, true, 'Changes says its Part went')
          assert.ok(await f.fixture.fake.ownRecordExists('parameter', await run.pkOf('parameter')))
          for (const unsent of after('parameter')) {
            await assertNeverSent(f, run.runId, keyOf(run.made, unsent))
          }
          await laterRun(f)
        } finally {
          await f.dispose()
        }
      },
    )

    for (const [kind, victim] of [
      ['manufacturer', 'create_part'],
      ['supplier', 'create_part'],
      ['supplier', 'manufacturer'],
    ] as const) {
      test(
        `a /${version} ${kind} whose ${victim} goes between its check and its create is refused, and rules out only what needs it`,
        { timeout: 120000 },
        async () => {
          const f = await partEffectsFixture(version)
          try {
            const run = await everyCreate(f, version)
            const result = await applyDeletingBeforeSend(f, run, kind, victim)

            assert.strictEqual(result.state, 'settled_incomplete')
            const refused = await run.state(kind)
            assert.deepEqual(
              [refused.certainty, refused.rejected, refused.remotePks],
              ['none', true, []],
            )
            // The stock needs only the Part, so it is still made while that stands, with `/5`'s note.
            const line = version === 5 ? 2 : 1
            const stock = victim === 'create_part' ? 0 : line
            assert.lengthOf(await writes(f), CREATE_KINDS.indexOf(kind) + 1 + stock)
          } finally {
            await f.dispose()
          }
        },
      )
    }

    test(
      `a /${version} supplier is not sent once its manufacturer Part was deleted, and the stock still is`,
      { timeout: 120000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const run = await everyCreate(f, version)
          const stopped = await applyDeletingAfter(f, run, 'manufacturer', 'manufacturer')

          assert.strictEqual(stopped.state, 'settled_incomplete')
          await assertNeverSent(f, run.runId, run.made.supplierKey)

          const resume = await f.recover(run.runId, run.made.stockKey, 'resume_effect')
          await f.apply(run.runId, { recoveryIds: [resume] })
          assert.strictEqual((await run.state('create_stock')).certainty, 'confirmed')
          assert.lengthOf(await f.requests('POST', '/api/company/part/'), 0)
        } finally {
          await f.dispose()
        }
      },
    )

    test(
      `a /${version} stock line is not sent to a new location that was deleted`,
      { timeout: 120000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const run = await everyCreate(f, version)
          const stopped = await applyDeletingAfter(f, run, 'supplier', 'create_location')

          assert.strictEqual(stopped.state, 'settled_incomplete')
          await assertNeverSent(f, run.runId, run.made.stockKey)
          assert.lengthOf(await f.requests('POST', '/api/stock/'), 0)
          await laterRun(f)
        } finally {
          await f.dispose()
        }
      },
    )

    /** What each create's deletion rules out for good. */
    const RULED_OUT: Record<CreateKind, readonly CreateKind[]> = {
      create_location: ['create_stock'],
      create_company: [],
      create_part: ['parameter', 'manufacturer', 'supplier', 'create_stock'],
      parameter: [],
      manufacturer: ['supplier'],
      supplier: [],
      create_stock: [],
    }

    for (const kind of CREATE_KINDS) {
      test(
        `an unknown /${version} ${kind} whose record was deleted settles, and only what needs it is ruled out`,
        { timeout: 180000 },
        async () => {
          const f = await partEffectsFixture(version)
          try {
            const run = await unknownCreate(f, version, kind)
            const key = keyOf(run.made, kind)
            const sent = (await writes(f)).length
            await deleteCreated(f, kind, await run.pkOf(kind))
            await expect(laterRun(f)).rejects.toThrow(/source_history_unsettled|source_reserved/)

            const result = await verify(f, run.runId, key)

            assert.strictEqual(result.state, 'settled_incomplete')
            const state = await run.state(kind)
            assert.deepEqual(
              [state.certainty, state.conflict, state.remotePks.length],
              ['none', 'own_record_missing', 1],
            )
            assert.deepEqual(await offer(f, run.runId, key), {
              recovery_action: null,
              conflict: 'own_record_missing',
            })
            for (const recovery of ['verify_effect', 'resume_effect'] as const) {
              await expect(f.recover(run.runId, key, recovery)).rejects.toThrow(
                /effect_conflict_recorded/,
              )
            }
            assert.strictEqual((await writes(f)).length, sent, 'nothing is sent again')
            for (const unsent of RULED_OUT[kind]) {
              await assertNeverSent(f, run.runId, keyOf(run.made, unsent))
            }
            for (const open of after(kind).filter((item) => !RULED_OUT[kind].includes(item))) {
              assert.strictEqual(
                (await offer(f, run.runId, keyOf(run.made, open))).recovery_action,
                'resume_effect',
                open,
              )
            }
            await laterRun(f)
          } finally {
            await f.dispose()
          }
        },
      )
    }

    // The other kinds share this rule, which `deleted-parent.service.test.ts` covers for each.
    test(
      `an unknown /${version} supplier stays verifiable while the read of its record proves nothing`,
      { timeout: 180000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const run = await unknownCreate(f, version, 'supplier')
          const key = run.made.supplierKey
          await deleteCreated(f, 'supplier', await run.pkOf('supplier'))
          for (const answer of UNPROVING_OWN_READS) {
            await f.fixture.fake.fault(answer)
            await verify(f, run.runId, key)
            await f.fixture.fake.fault('none')
            const state = await run.state('supplier')
            assert.deepEqual([state.certainty, state.conflict], ['unknown', null], answer)
            const { recovery_action: action } = await offer(f, run.runId, key)
            assert.strictEqual(action, 'verify_effect', answer)
          }
          assert.strictEqual((await verify(f, run.runId, key)).state, 'settled_incomplete')
        } finally {
          await f.dispose()
        }
      },
    )

    test(
      `a confirmed /${version} create stays confirmed after its record was deleted`,
      { timeout: 180000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const run = await everyCreate(f, version)
          await f.apply(run.runId)
          const sent = (await writes(f)).length
          // Last made first, since a Part takes its other records with it.
          for (const kind of [...CREATE_KINDS].reverse()) {
            await deleteCreated(f, kind, await run.pkOf(kind))
            await verify(f, run.runId, keyOf(run.made, kind))
            const state = await run.state(kind)
            assert.deepEqual(
              [state.certainty, state.conflict, state.verification],
              ['confirmed', null, 'missing_or_changed'],
              kind,
            )
          }
          assert.strictEqual((await writes(f)).length, sent)
        } finally {
          await f.dispose()
        }
      },
    )
  }
})
