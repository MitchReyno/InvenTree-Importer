import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import {
  AUTOMATION_NOTE_TEXT,
  automationIntentNotes,
  automationRequested,
  automationNoteId,
  captureContextNotes,
  captureContextRecords,
  evidenceNotes,
  isAutomationIntentNote,
} from './context-input.ts'

const BATCH = '11111111-1111-4111-8111-111111111111'
const OTHER_BATCH = '22222222-2222-4222-8222-222222222222'
const AT = '2026-01-01T00:00:00.000Z'

function record(id: string, subjectId: string | null, tags: unknown = { mode: 'unknown' }) {
  return {
    id,
    subject_id: subjectId,
    version: '3',
    value: {
      supplier: { mode: 'unknown' },
      purchase_date: { mode: 'set', value: '2026-01-02' },
      tags,
    },
    actor_id: 'actor',
    created_at: AT,
  }
}

const snapshot = (fields: object) =>
  ({ ...EMPTY_CAPTURE, id: BATCH, ...fields }) as unknown as CaptureSnapshotDto

describe('context-input', () => {
  test("a subject's context is its own and the batch's, never another subject's", () => {
    const capture = snapshot({
      context: [record('batch', null), record('mine', 'lot-1'), record('theirs', 'lot-2')],
    })
    const ids = (subjectId: string | null) =>
      captureContextRecords(capture, subjectId).map((item) => item.id)

    assert.deepEqual(ids('lot-1'), ['batch', 'mine'])
    assert.deepEqual(ids(null), ['batch'])
    assert.deepEqual(captureContextRecords(snapshot({}), 'lot-1'), [])
  })

  test('a context note is a human one, with tags length-prefixed so none can forge another', () => {
    const tags = { mode: 'set', value: ['a\n3:abc', 'Ω', '😀'] }
    const [note] = captureContextNotes(
      snapshot({ context: [record('mine', 'lot-1', tags)] }),
      'lot-1',
    )

    assert.deepEqual(note, {
      id: 'mine',
      subject_id: 'lot-1',
      text: [
        'Human capture context, not approved inventory effects:',
        'Version: 3',
        'Supplier: {"mode":"unknown"}',
        'Purchase date: {"mode":"set","value":"2026-01-02"}',
        'Tags mode: set',
        'Tag values (UTF-16 length-prefixed, without escaping):',
        '7:a\n3:abc',
        '1:Ω',
        '2:😀',
      ].join('\n'),
      actor_id: 'actor',
      created_at: AT,
      producer: 'human',
    })
  })

  test("the automation note's ID is a stable UUID of its batch", () => {
    assert.match(
      automationNoteId(BATCH),
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    assert.strictEqual(automationNoteId(BATCH), automationNoteId(BATCH))
    assert.notStrictEqual(automationNoteId(BATCH), automationNoteId(OTHER_BATCH))
  })

  test('only the server-made note is not evidence; the same words from a person are', () => {
    const made = { id: automationNoteId(BATCH), text: AUTOMATION_NOTE_TEXT }
    const typed = { id: 'note', text: AUTOMATION_NOTE_TEXT }
    const edited = { ...made, text: `${AUTOMATION_NOTE_TEXT} ` }

    assert.isTrue(isAutomationIntentNote(made, BATCH))
    assert.isFalse(isAutomationIntentNote(made, OTHER_BATCH))
    assert.deepEqual(evidenceNotes([made, typed, edited], BATCH), [typed, edited])
  })

  test('only a batch that asked for Auto tags gets the note', () => {
    const intent = (auto: boolean) =>
      snapshot({
        settings_intent: {
          value: { shared_tags: { auto } },
          actor_id: 'actor',
          created_at: AT,
        },
      })

    assert.deepEqual(automationIntentNotes(snapshot({})), [])
    assert.deepEqual(automationIntentNotes(intent(false)), [])
    const [note, ...others] = automationIntentNotes(intent(true))
    assert.deepEqual(others, [])
    assert.isTrue(isAutomationIntentNote(note!, BATCH))
    assert.isTrue(automationRequested({ batch_id: BATCH, notes: [note!] }))
    assert.isFalse(automationRequested({ batch_id: OTHER_BATCH, notes: [note!] }))
    assert.isFalse(automationRequested({ batch_id: BATCH, notes: [] }))
    assert.deepEqual([note!.subject_id, note!.actor_id, note!.created_at], [null, 'actor', AT])
  })
})
