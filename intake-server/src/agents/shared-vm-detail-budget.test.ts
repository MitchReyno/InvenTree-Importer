// The rule for a failed turn's detail record: its I/O is optional and bounded on both sides, by
// what the host says it has left, so losing the detail never delays, drops or changes the outcome,
// the report or the trailer.
import { test, type TestContext, describe } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  awaitRecordedEnd,
  commandDigest,
  DETAIL_READ_BUDGET_MS,
  journalTurn,
  journalTurnEnd,
  type JournalFiles,
} from '#/agents/shared-vm/journal.ts'
import { journalEnvelope } from '#/agents/shared-vm/turn-end.ts'
import { detailClock, ioSettled } from '#test/support/detail-clock.ts'
import { testScope } from '#test/support/test-scope.ts'
import { heldRead, drops, late } from '#test/support/held-read.ts'

describe('shared-vm-detail-budget', () => {
  const journalCommand = { turn: '1', lineage: 'lineage', text: 'opening' }

  const claude = journalEnvelope('claude')

  /** A complete failed entry with its valid record. */
  async function recordedEntry(t: TestContext) {
    const root = await mkdtemp(join(tmpdir(), 'detail-budget-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'attempt-1')
    await journalTurn(path, journalCommand, async () => 'agent_turn_failed')
    await writeFile(
      path + '.detail',
      commandDigest(journalCommand) + '\n{"cause":"agent_frame_capacity"}\n',
    )
    return path
  }

  const outcomeAlone = { outcome: 'agent_turn_failed' }

  /** The probe's and the replay's reads of the entry at `path`, the way the guest makes them. */
  function reads(path: string, signal = new AbortController().signal) {
    return [
      [
        'probe',
        (files: JournalFiles) =>
          awaitRecordedEnd(path, journalCommand, { envelope: claude, files, signal }),
      ],
      [
        'replay',
        (files: JournalFiles) =>
          journalTurnEnd(path, journalCommand, async () => assert.fail('executed twice'), {
            envelope: claude,
            files,
            signal,
          }),
      ],
    ] as const
  }

  for (const step of ['open', 'read', 'close'] as const) {
    test(`a record whose ${step} stalls gives the outcome alone at the read budget`, async (t) => {
      const scope = testScope(t)
      const path = await recordedEntry(t)
      const clock = detailClock(t, scope)
      for (const [name, read] of reads(path)) {
        const held = heldRead(scope, step)
        const armedBefore = clock.delays.length
        let answered: unknown
        const reading = drops(() => read(held.files)).then((value) => (answered = value))
        scope.start(reading)
        await held.reached
        await clock.armed(armedBefore + 1)
        clock.advance(DETAIL_READ_BUDGET_MS - 1)
        await ioSettled()
        assert.equal(answered, undefined, `${name} still reading before the budget`)
        clock.advance(1)
        await reading
        assert.deepEqual(answered, { value: outcomeAlone, events: [late] }, name)
        // The late read still closes its handle once its I/O returns.
        held.release()
        await held.closed
      }
      assert.deepEqual(clock.delays, [DETAIL_READ_BUDGET_MS, DETAIL_READ_BUDGET_MS])
    })
  }

  test('a read with less than the budget left before its deadline gives up exactly then', async (t) => {
    const scope = testScope(t)
    const path = await recordedEntry(t)
    const clock = detailClock(t, scope)
    const allowance = 120
    const held = heldRead(scope, 'read')
    let answered: unknown
    const reading = drops(() =>
      journalTurnEnd(path, journalCommand, async () => assert.fail('executed twice'), {
        envelope: claude,
        files: held.files,
        readBy: clock.now + allowance,
      }),
    ).then((value) => (answered = value))
    scope.start(reading)
    await held.reached
    await clock.armed()
    clock.advance(allowance - 1)
    await ioSettled()
    assert.equal(answered, undefined, 'still reading a millisecond before its allowance')
    clock.advance(1)
    await reading
    assert.deepEqual(answered, { value: outcomeAlone, events: [late] })
    assert.deepEqual(clock.delays, [allowance])
    held.release()
    await held.closed
  })

  /** A probe and a replay, each with a read deadline `allowance` after `start`. */
  function readsBy(path: string, readBy: number) {
    return [
      [
        'probe',
        (files: JournalFiles) =>
          awaitRecordedEnd(path, journalCommand, {
            envelope: claude,
            files,
            signal: new AbortController().signal,
            readBy,
          }),
      ],
      [
        'replay',
        (files: JournalFiles) =>
          journalTurnEnd(path, journalCommand, async () => assert.fail('executed twice'), {
            envelope: claude,
            files,
            readBy,
          }),
      ],
    ] as const
  }

  test('a read that finishes after its deadline, before the overdue timer runs, is dropped as late', async (t) => {
    const scope = testScope(t)
    const path = await recordedEntry(t)
    const clock = detailClock(t, scope)
    const allowance = 120
    for (const [name, read] of readsBy(path, clock.now + allowance)) {
      const start = clock.now
      const held = heldRead(scope, 'read')
      const reading = drops(() => read(held.files))
      scope.start(reading)
      await held.reached
      // The I/O wins the race against its timer, which never runs, but returns past the deadline.
      clock.now = start + allowance + 1
      held.release()
      assert.deepEqual(await reading, { value: outcomeAlone, events: [late] }, name)
      await held.closed
      clock.now = start
    }
  })

  test('a pause between computing the read deadline and arming its timer only shortens the wait', async (t) => {
    const scope = testScope(t)
    const path = await recordedEntry(t)
    const clock = detailClock(t, scope)
    const allowance = 120
    for (const [name, read] of readsBy(path, clock.now + allowance)) {
      const start = clock.now
      const armedBefore = clock.delays.length
      const held = heldRead(scope, 'read')
      // The clock moves 10 ms just after the read takes its deadline.
      clock.stepAfterNextRead(10)
      const reading = drops(() => read(held.files))
      scope.start(reading)
      await held.reached
      await clock.armed(armedBefore + 1)
      assert.equal(clock.delays.at(-1), allowance - 10, `${name}: the timer gets what is left`)
      // Past the one deadline, though within an allowance counted again from the later reading.
      clock.now = start + allowance + 5
      held.release()
      assert.deepEqual(await reading, { value: outcomeAlone, events: [late] }, name)
      await held.closed
      clock.now = start
    }
  })

  test('a pause after the read is checked, before its fields are used, drops it as late', async (t) => {
    const scope = testScope(t)
    const path = await recordedEntry(t)
    const clock = detailClock(t, scope)
    const allowance = 120
    for (const [name, read] of readsBy(path, clock.now + allowance)) {
      const start = clock.now
      const held = heldRead(scope, 'read')
      const reading = drops(() => read(held.files))
      scope.start(reading)
      await held.reached
      // `settledBy` reads the clock a millisecond before the deadline and keeps the read; a pause
      // then carries the clock past it before the reader uses the fields.
      clock.now = start + allowance - 1
      clock.stepAfterNextRead(6)
      held.release()
      assert.deepEqual(await reading, { value: outcomeAlone, events: [late] }, name)
      await held.closed
      clock.now = start
    }
  })

  test('a deadline crossed while the record is being decoded drops it as late', async (t) => {
    const scope = testScope(t)
    const path = await recordedEntry(t)
    const clock = detailClock(t, scope)
    const allowance = 120
    for (const name of ['probe', 'replay']) {
      const start = clock.now
      const held = heldRead(scope, 'read')
      // Decoding the fields takes the clock past the deadline the read itself still met.
      const envelope = {
        ...claude,
        read: (...args: Parameters<typeof claude.read>) => {
          clock.now = start + allowance + 1
          return claude.read(...args)
        },
      }
      const options = { envelope, files: held.files, readBy: start + allowance }
      const reading = drops(() =>
        name === 'probe'
          ? awaitRecordedEnd(path, journalCommand, {
              ...options,
              signal: new AbortController().signal,
            })
          : journalTurnEnd(
              path,
              journalCommand,
              async () => assert.fail('executed twice'),
              options,
            ),
      )
      scope.start(reading)
      await held.reached
      clock.now = start + allowance - 1
      held.release()
      assert.deepEqual(await reading, { value: outcomeAlone, events: [late] }, name)
      await held.closed
      clock.now = start
    }
  })

  test('a probe aborted while its record read is held answers at once from the outcome', async (t) => {
    const scope = testScope(t)
    const path = await recordedEntry(t)
    // No detail timer runs, so only the abort ends the read.
    detailClock(t, scope)
    for (const index of [0, 1]) {
      const aborting = new AbortController()
      const held = heldRead(scope, 'read')
      const [name, read] = reads(path, aborting.signal)[index]
      const answer = drops(() => read(held.files))
      scope.start(answer)
      await held.reached
      aborting.abort()
      assert.deepEqual(await answer, { value: outcomeAlone, events: [late] }, name)
      held.release()
      await held.closed
    }
  })

  test('a record read in time is recovered by the probe and the replay', async (t) => {
    const scope = testScope(t)
    const path = await recordedEntry(t)
    // The read's timer never runs, so only the read's own I/O settles it.
    detailClock(t, scope)
    const recovered = { outcome: 'agent_turn_failed', cause: 'agent_frame_capacity' }
    for (const [name, read] of reads(path)) {
      assert.deepEqual(await read(fs), recovered, name)
    }
  })
})
