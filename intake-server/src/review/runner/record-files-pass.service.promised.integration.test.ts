import { assert, describe, onTestFinished, test } from 'vitest'
import { PROVENANCE_PROMISES, type ProvenancePromise } from '@invimport/contracts'
import { useSystemClock } from '#test/support/clocks.ts'
import { setArchived } from '#test/support/continuation.ts'
import { applyInProcess } from '#test/support/in-process-apply.ts'
import { manualFixture, type ManualFixture } from '#test/support/manual.ts'
import {
  attemptDispatch,
  chooseEffect,
  linkEffect,
  readRun,
  requestCancel,
  startedDispatch,
  writer,
  type Check,
} from '#test/support/manual-dispatch.ts'
import {
  appliedRound,
  applyDispatched,
  pressFiles,
  sendFiles,
} from '#test/support/record-files-pass.ts'

useSystemClock()

const DONE = { state: 'ended', ended: 'done' } as const

/** A deployment whose rounds have provenance files, and what the pages read of them. */
async function rounds() {
  const fixture = await manualFixture({ fifth: true })
  onTestFinished(() => fixture.dispose())
  const read = async (runId: string) => (await readRun(fixture, runId)).record_files!
  const uploads = async () =>
    (await fixture.fake.records()).filter(
      ({ method, path }) => method === 'POST' && path === '/api/attachment/',
    ).length
  /** How many files InvenTree was sent by `work`. */
  const sentBy = async (work: () => Promise<unknown>) => {
    const before = await uploads()
    await work()
    return (await uploads()) - before
  }
  const attach = async (runId: string) => {
    assert.strictEqual((await pressFiles(fixture, runId, 'attach')).status, 200)
  }
  return { fixture, read, sentBy, attach }
}

/** A cancelled round that had made one stock item, so it has a file. */
async function cancelledRound(fixture: ManualFixture) {
  const dispatch = await startedDispatch(fixture, { lots: ['a', 'b'] })
  const made = (await fixture.fake.items()).length
  let cancelled = false
  const checkpoint = async (phase: string) => {
    if (phase === 'result_committed' && !cancelled && (await fixture.fake.items()).length > made) {
      cancelled = true
      await requestCancel(fixture, dispatch.runId)
    }
  }
  await attemptDispatch(fixture, dispatch, writer('ok'), undefined, undefined, {
    apply: (_config, { runId, recoveryIds }) =>
      applyInProcess(fixture, runId, { recoveryIds, checkpoint }),
    release: async () => undefined,
  })
  return dispatch.runId
}

/** What waits for `reason` is sent once the check passes: a round, then its files. */
async function sentOncePassed(reason: Exclude<Check, 'ok'>) {
  const { fixture, read, sentBy } = await rounds()
  const dispatch = await startedDispatch(fixture)
  await attemptDispatch(fixture, dispatch, writer(reason))
  assert.strictEqual((await readRun(fixture, dispatch.runId)).dispatch_waiting, reason)
  await applyDispatched(fixture, dispatch)
  assert.strictEqual((await readRun(fixture, dispatch.runId)).state, 'settled_complete')

  const held = await sentBy(() =>
    sendFiles(fixture, { checkWriter: writer(reason) }).catch(() => undefined),
  )
  assert.deepInclude(await read(dispatch.runId), { state: 'queued', waiting_on: reason })
  assert.strictEqual(held, 0)

  assert.strictEqual(await sentBy(() => sendFiles(fixture)), 1)
  assert.deepInclude(await read(dispatch.runId), { ...DONE, attached: 1 })
}

const CASES: Record<ProvenancePromise, () => Promise<void>> = {
  async check_passed() {
    for (const reason of [
      'server_version_unsupported',
      'server_version_unreadable',
      'writer_identity_unreadable',
    ] as const) {
      await sentOncePassed(reason)
    }
  },

  check_restarted: () => sentOncePassed('writer_identity_changed'),

  async provenance_sent() {
    const { fixture, read, sentBy } = await rounds()
    const dispatch = await startedDispatch(fixture)
    assert.strictEqual(await sentBy(() => sendFiles(fixture)), 0)
    await applyDispatched(fixture, dispatch)
    const before = await readRun(fixture, dispatch.runId)
    await fixture.fake.fault('attachment_refused_stockitem')

    assert.strictEqual(await sentBy(() => sendFiles(fixture)), 1)

    await fixture.fake.fault('')
    assert.strictEqual((await read(dispatch.runId)).attached, 0)
    // The files and what tells readers of them are all that differs.
    const same = { record_files: null, revision: null, cursor: null }
    const after = await readRun(fixture, dispatch.runId)
    assert.deepEqual({ ...after, ...same }, { ...before, ...same } as never)
  },

  async provenance_again() {
    const { fixture, read, sentBy, attach } = await rounds()
    // Each reason a file isn't attached, and whether InvenTree had kept it all the same.
    for (const [fault, reason, resent] of [
      ['attachment_refused_stockitem', 'refused', 1],
      ['attachment_refused_kept_stockitem', 'refused', 0],
      ['attachment_drop_stockitem', 'not_known', 0],
      ['own_read_forbidden', 'not_allowed', 1],
      ['own_read_unavailable', 'not_sent', 1],
      ['attachment_wrong_bytes', 'changed', 0],
    ] as const) {
      const { runId } = await appliedRound(fixture)
      await fixture.fake.fault(fault)
      await sendFiles(fixture)
      await fixture.fake.fault('')
      const { unattached, can_attach: offered } = await read(runId)
      assert.deepEqual([unattached[0]!.reason, offered], [reason, true], fault)
      assert.isFalse(await sendFiles(fixture), 'nothing goes by itself')

      await attach(runId)

      assert.strictEqual(await sentBy(() => sendFiles(fixture)), resent, fault)
      assert.deepInclude(await read(runId), { ...DONE, attached: 1 })
      assert.strictEqual((await pressFiles(fixture, runId, 'attach')).status, 409)
    }
    // One the app's setup refused, one whose runner died, one of a cancelled round and one of an
    // archived batch.
    const refused = await appliedRound(fixture)
    await sendFiles(fixture, { profile: { effectsCapability: 'owned-fake-effects/4' } })
    assert.deepInclude(await read(refused.runId), { ended: 'unavailable', can_attach: true })
    const interrupted = await appliedRound(fixture)
    await sendFiles(fixture, { start: () => Promise.reject(new Error('died')) })
    assert.strictEqual((await read(interrupted.runId)).ended, 'interrupted')
    const capture = await fixture.seedCapture()
    const archived = await appliedRound(fixture, { capture })
    await fixture.fake.fault('attachment_refused_stockitem')
    await sendFiles(fixture)
    await fixture.fake.fault('')
    await setArchived(fixture, capture.batch.id, true)
    const cancelled = await cancelledRound(fixture)
    await sendFiles(fixture)
    for (const runId of [refused.runId, interrupted.runId, archived.runId, cancelled]) {
      await attach(runId)
      assert.strictEqual(await sentBy(() => sendFiles(fixture)), 1)
      assert.deepInclude(await read(runId), { ...DONE, attached: 1 })
    }
  },

  async provenance_stopped() {
    const { fixture, read, sentBy, attach } = await rounds()
    const stopped = async () => {
      const { runId } = await appliedRound(fixture)
      await pressFiles(fixture, runId, 'stop')
      assert.strictEqual(await sentBy(() => sendFiles(fixture)), 0)
      assert.strictEqual((await read(runId)).ended, 'stopped')
      assert.isFalse(await sendFiles(fixture))
      return runId
    }
    const asked = await stopped()
    await attach(asked)
    assert.strictEqual(await sentBy(() => sendFiles(fixture)), 1)

    const worked = await stopped()
    const link = await linkEffect(fixture, worked)
    await applyDispatched(fixture, await chooseEffect(fixture, worked, link))
    assert.strictEqual(await sentBy(() => sendFiles(fixture)), 1)
    assert.deepInclude(await read(worked), { ...DONE, attached: 1 })
  },

  async provenance_cancelled() {
    const { fixture, read, sentBy, attach } = await rounds()
    const runId = await cancelledRound(fixture)
    const cancelled = { state: 'ended', ended: 'cancelled', total: 1, can_attach: true } as const

    assert.strictEqual(await sentBy(() => sendFiles(fixture)), 0)
    assert.deepInclude(await read(runId), cancelled)
    assert.isFalse(await sendFiles(fixture))

    await attach(runId)
    assert.strictEqual(await sentBy(() => sendFiles(fixture)), 1)

    // Behind another round whose check fails, so the runner doesn't come to it.
    const ahead = await appliedRound(fixture)
    const behind = await cancelledRound(fixture)
    const waits = { checkWriter: writer('writer_identity_unreadable') }
    await sendFiles(fixture, waits).catch(() => undefined)
    assert.deepInclude(await read(ahead.runId), { state: 'queued' })
    assert.deepInclude(await read(behind), cancelled)

    await attach(behind)
    assert.deepInclude(await read(behind), { state: 'queued', can_stop: true })
    assert.strictEqual(await sentBy(() => sendFiles(fixture)), 1)
    assert.strictEqual(await sentBy(() => sendFiles(fixture)), 1)
    assert.deepInclude(await read(behind), { ...DONE, attached: 1 })
  },

  async provenance_deleted() {
    const { fixture, read, sentBy } = await rounds()
    const { runId } = await appliedRound(fixture)
    const [item] = await fixture.fake.items()
    await fixture.fake.deleteItem(item!.pk)

    assert.strictEqual(await sentBy(() => sendFiles(fixture)), 0)

    const files = await read(runId)
    assert.deepInclude(files, { ...DONE, can_attach: false })
    assert.strictEqual(files.unattached[0]!.reason, 'record_deleted')
    assert.strictEqual((await pressFiles(fixture, runId, 'attach')).status, 409)
  },
}

describe('what the pages promise of provenance files', () => {
  for (const [key, promise] of Object.entries(PROVENANCE_PROMISES)) {
    test(promise, CASES[key as ProvenancePromise])
  }
})
