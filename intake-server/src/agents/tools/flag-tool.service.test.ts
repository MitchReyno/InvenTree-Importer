import { randomUUID } from 'node:crypto'
import { MAX_OPEN_LOT_FLAGS, type SessionBriefPageDto } from '@invimport/contracts'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { groupedLots, sessionPrincipal } from '#test/support/session-principals.ts'
import { manualInputFixture } from '#test/support/processing-input.ts'
import type { SessionPrincipal } from './capability.service.ts'
import type { FlagCall } from './flag-call.ts'
import { applyFlag, briefWithFlags, flagLot } from './flag-tool.service.ts'
import { ToolRefusal } from './refusal.ts'
import type { LockedCapture } from './session-tool-context.ts'

describe('raising and withdrawing a flag', () => {
  const snapshot = manualInputFixture()
  const principal = sessionPrincipal({ capture: snapshot })
  const lotId = principal.subjectId!
  const raise = (more: object = {}) =>
    ({ kind: 'problem', lotId, fields: ['quantity'], text: 'Too many.', ...more }) as FlagCall

  /** The stored flag as the repository's reads return it. */
  const stored = (more: object = {}) => ({
    id: randomUUID(),
    lot_id: lotId,
    job_id: principal.jobId,
    kind: 'problem',
    fields: ['quantity'],
    text: 'Too many.',
    state: 'open',
    ...more,
  })

  function database({ flag, open = 0 }: { flag?: object; open?: number } = {}) {
    return fakePool([
      // A lot Match has never seen has no identity to compare
      { match: 'from "processing_match"', reply: () => [] },
      { match: 'processing_question_figure', reply: () => [{ bytes: '0' }] },
      { match: /count[^]*state='open'/, reply: () => [{ count: open }] },
      { match: /^SELECT count/, reply: () => [{ count: 0 }] },
      { match: /^SELECT id[^]*processing_lot_flag/, reply: () => (flag ? [flag] : []) },
      { match: /^(INSERT INTO|UPDATE) public.processing_lot_flag/, reply: () => [] },
      { match: 'update "ui_stream"', reply: () => [['7']] },
      { match: /ui_event/, reply: () => [] },
    ])
  }

  async function apply(call: FlagCall, state: Parameters<typeof database>[0], as = principal) {
    const { pool, queries, unknown } = database(state)
    const capture = { snapshot, streamId: randomUUID() } as unknown as LockedCapture
    const outcome: object = await applyFlag(await pool.connect(), as, capture, call).catch(
      (error: unknown) => {
        assert.instanceOf(error, ToolRefusal)
        return { refused: error.code, path: error.listIssues()?.[0].path }
      },
    )
    assert.deepEqual(unknown, [])
    const written = queries.filter(({ text }) => /^(INSERT INTO|UPDATE) /.test(text)).length
    const told = queries.some(({ text }) => text.includes('ui_event'))
    return { outcome, written, told }
  }

  test('a new flag is stored open and told to the batch', async () => {
    const { outcome, written, told } = await apply(raise(), { open: MAX_OPEN_LOT_FLAGS - 1 })
    assert.include(outcome, { state: 'open', created: true, kind: 'problem', lot_id: lotId })
    assert.isTrue(told)
    assert.strictEqual(written, 1)
  })

  test('the lineage’s same flag is returned as it stands, even with the lot full', async () => {
    for (const state of ['open', 'resolved']) {
      const flag = stored({ state })
      const { outcome, written, told } = await apply(raise(), { flag, open: MAX_OPEN_LOT_FLAGS })
      assert.include(outcome, { id: flag.id, state, created: false })
      assert.deepEqual([written, told], [0, false])
    }
  })

  test('a ninth open flag of its kind is refused', async () => {
    const { outcome, written } = await apply(raise(), { open: MAX_OPEN_LOT_FLAGS })
    assert.deepEqual(outcome, { refused: 'capacity_reached', path: undefined })
    assert.strictEqual(written, 0)
  })

  test('a lot session flags only its own live lot, and the lead any live lot', async () => {
    const lead = sessionPrincipal({ stage: 'examine', capture: snapshot })
    assert.include((await apply(raise(), {}, lead)).outcome, { created: true })
    assert.include((await apply(raise(), {})).outcome, { created: true })
    const elsewhere = { ...principal, subjectId: randomUUID() } as SessionPrincipal
    const refused = { refused: 'validation_failed', path: '/lot_id' }
    assert.deepEqual((await apply(raise(), {}, elsewhere)).outcome, refused)
    assert.deepEqual((await apply(raise({ lotId: randomUUID() }), {}, lead)).outcome, refused)
  })

  test('only its own open flag is withdrawn', async () => {
    const withdraw = { withdraw: randomUUID() }
    const { outcome, told } = await apply(withdraw, { flag: stored() })
    assert.include(outcome, { state: 'withdrawn', created: false })
    assert.isTrue(told)
    for (const flag of [
      undefined,
      stored({ job_id: randomUUID() }),
      stored({ state: 'withdrawn' }),
      stored({ state: 'resolved' }),
    ]) {
      const { outcome: refused, written } = await apply(withdraw, { flag })
      assert.deepEqual(refused, { refused: 'validation_failed', path: '/withdraw' })
      assert.strictEqual(written, 0)
    }
  })

  test('a brief’s first page alone gives the lineage’s open flags on live lots', async () => {
    const page = (number: number) => ({ page: number, revision: '3' }) as SessionBriefPageDto
    const read = async (number: number) => {
      const { pool, queries } = fakePool([
        { match: 'capture_lot_retirement', reply: () => [['retired']] },
        {
          match: 'processing_lot_flag',
          reply: () => [
            { id: 'kept', lot_id: 'live' },
            { id: 'gone', lot_id: 'retired' },
          ],
        },
      ])
      const shown = await briefWithFlags(await pool.connect(), principal, page(number))
      return { shown, asked: queries.map((query) => query.values) }
    }
    assert.deepEqual(await read(1), {
      shown: { revision: '3', brief: page(1), open_flags: [{ id: 'kept', lot_id: 'live' }] },
      asked: [[principal.jobId], [principal.batchId]],
    } as never)
    assert.deepEqual(await read(2), {
      shown: { revision: '3', brief: page(2) },
      asked: [],
    } as never)
  })

  test('a group acts as the lot named, or the lot whose lineage raised the flag', async () => {
    const { group, peer } = groupedLots()
    const lotFor = async (as: SessionPrincipal, call: FlagCall, flag?: object) =>
      flagLot(await database({ flag }).pool.connect(), as, call)

    assert.strictEqual(await lotFor(group, raise({ lotId: peer.subjectId })), peer.subjectId)
    const withdraw = { withdraw: randomUUID() }
    const own = stored({ job_id: peer.jobId })
    assert.strictEqual(await lotFor(group, withdraw, own), peer.subjectId)
    // The lead's flag on the group's own lot is not the group's to withdraw.
    const refused = await lotFor(group, withdraw, stored({ job_id: randomUUID() })).catch(
      (error: unknown) => error,
    )
    assert.instanceOf(refused, ToolRefusal)
    assert.isUndefined(await lotFor(principal, withdraw, own))
  })
})
