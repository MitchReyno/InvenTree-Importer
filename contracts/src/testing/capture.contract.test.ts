import { assert, describe, test } from 'vitest'
import {
  captureLot,
  captureNote,
  captureSnapshot,
  checkedCapture,
  nextCapture,
  type CaptureStep,
} from './capture.ts'
import { TEST_IDS, testId } from './ids.ts'

const LATER = '2026-11-02T00:01:00.000Z'
/** A new batch once the operator has added one lot. */
const oneLot = () =>
  nextCapture(captureSnapshot(), { events: 1, batch: 1 }, (read) => ({
    ...read,
    lots: [captureLot()],
  }))

describe('capture', () => {
  test('a new batch is empty at revision 1, with its creation note', () => {
    const read = captureSnapshot({ updated_at: LATER })

    assert.deepInclude(read, { revision: '1', lots: [], parts: [], observations: [] })
    assert.strictEqual(read.cursor.sequence, '1')
    assert.deepEqual(
      read.notes.map((note) => note.created_at),
      [LATER],
    )
  })

  test('a lot’s contribution key follows its ID, unless the ID is no ID', () => {
    const [first, second] = [testId('a', 1), testId('a', 2)].map((id) => captureLot({ id }))

    assert.notStrictEqual(first.contribution_key, second.contribution_key)
    assert.strictEqual(captureLot({ id: first.id }).contribution_key, first.contribution_key)
    assert.throws(() => captureLot({ id: 7 as unknown as string }), /^CaptureLot refuses .*\/id/)
  })

  test('a note is dated as the server writes a time', () => {
    assert.strictEqual(captureNote({ created_at: LATER }).created_at, LATER)
    for (const created_at of ['2026-11-02T00:01:00Z', 'yesterday']) {
      assert.throws(() => captureNote({ created_at }), `/created_at ${created_at}`)
    }
  })

  test('a read no server holds is refused by what is wrong with it', () => {
    const read = oneLot()
    const [lot] = read.lots
    const refused = (change: object, problem: string | RegExp) =>
      assert.throws(() => checkedCapture({ ...read, ...change }), problem)

    assert.strictEqual(checkedCapture(read), read)
    refused({ revision: '1' }, '/revision holds subjects at creation')
    refused({ updated_at: 'yesterday' }, '/updated_at yesterday is not an ISO time')
    refused(
      { notes: [captureNote(), { ...captureNote({ id: testId('e', 1) }), created_at: 'today' }] },
      '/notes/1/created_at today is not an ISO time',
    )
    refused({ notes: [captureNote({ actor_id: testId('d', 1) })] }, 'actor_id')
    refused({ notes: [captureNote(), captureNote()] }, `/notes ${TEST_IDS.note} is listed twice`)
    refused({ lots: [lot, { ...lot, id: testId('a', 2) }] }, 'contribution_key')
  })

  describe('a step', () => {
    /** Steps a one-lot read, each change and step valid unless the test says otherwise. */
    const step = (by: CaptureStep, change?: Parameters<typeof nextCapture>[2]) =>
      nextCapture(oneLot(), by, change)
    const rename = (read: ReturnType<typeof oneLot>) => ({
      ...read,
      lots: read.lots.map((lot) => ({ ...lot, label: 'Renamed' })),
    })

    test('raises what it names, and the cursor by its events', () => {
      const before = oneLot()
      const after = step({ events: 2, batch: 1, lots: { [TEST_IDS.lot]: 1 } }, rename)

      assert.deepEqual(
        [before.revision, before.cursor.sequence, before.lots[0].revision],
        ['2', '2', '1'],
      )
      assert.deepEqual(
        [after.revision, after.cursor.sequence, after.lots[0].revision],
        ['3', '4', '2'],
      )
      assert.strictEqual(after.lots[0].label, 'Renamed')
    })

    test('raises only what the batch holds, under an event', () => {
      assert.throws(() => step({ events: 0, batch: 1 }), 'step_revision_without_event')
      assert.throws(
        () => step({ events: 1, lots: { [testId('a', 9)]: 1 } }),
        'capture_step_unknown_lot',
      )
      assert.throws(
        () => step({ events: 1, parts: { [testId('b', 9)]: 1 } }),
        'capture_step_unknown_part',
      )
    })

    test('owns the revisions and the cursor', () => {
      for (const change of [
        { revision: '9' },
        { cursor: { stream_id: TEST_IDS.stream, sequence: '9' } },
        { cursor: { stream_id: testId('d', 1), sequence: '3' } },
        { lots: [captureLot({ revision: '9' })] },
      ]) {
        assert.throws(
          () => step({ events: 1, batch: 1 }, (read) => ({ ...read, ...change })),
          'capture_step_owns_revisions',
        )
      }
    })

    test('raises the batch for an edit, but not for an inventory observation', () => {
      const observe = (read: ReturnType<typeof oneLot>) => ({
        ...read,
        observations: [
          {
            id: testId('c', 1),
            model: 'part' as const,
            pk: '4',
            target_context_id: TEST_IDS.targetContext,
            label: 'LM358N',
            observed_at: LATER,
          },
        ],
      })

      assert.throws(() => step({ events: 1 }, rename), 'capture_step_edit_unraised')
      // The same content rebuilt in another order is no edit.
      const { defaults, ...rest } = oneLot()
      const { location, quantity } = defaults
      step({ events: 1 }, (read) => ({ ...rest, ...read, defaults: { location, quantity } }))
      assert.strictEqual(step({ events: 1 }, observe).revision, '2')
      assert.throws(() => step({ events: 0 }, observe), 'capture_step_observation_unpublished')
      assert.throws(
        () => step({ events: 1, batch: 1 }, (read) => rename(observe(read))),
        'the step needs 2 events',
      )
    })

    test('keeps every note, and dates a new one within itself', () => {
      const add =
        (created_at: string, updated_at: string) => (read: ReturnType<typeof oneLot>) => ({
          ...read,
          updated_at,
          notes: [...read.notes, captureNote({ id: testId('e', 1), created_at })],
        })
      const created = captureSnapshot().updated_at

      assert.throws(
        () => step({ events: 1, batch: 1 }, (read) => ({ ...read, notes: [] })),
        'capture_step_row_rewritten',
      )
      assert.lengthOf(step({ events: 1, batch: 1 }, add(LATER, LATER)).notes, 2)
      assert.throws(
        () => step({ events: 1, batch: 1 }, add(created, LATER)),
        'is not dated within the step',
      )
      // Over two events the note may belong to the first.
      assert.lengthOf(step({ events: 2, batch: 2 }, add(created, LATER)).notes, 2)
      assert.throws(
        () => step({ events: 2, batch: 2 }, add(LATER, created)),
        'is not dated within the step',
      )
    })
  })
})
