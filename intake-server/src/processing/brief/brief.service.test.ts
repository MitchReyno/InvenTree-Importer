import { assert, describe, test } from 'vitest'
import { briefScope, sessionLeadInputManifest } from '#/processing/session-input.ts'
import {
  NOTED_EVIDENCE,
  NOTED_EVIDENCE_NOTE,
  NOTED_INSTRUCTION,
  NOTED_LOT_NOTE,
  notedMedia,
} from '#test/support/noted-media.ts'
import { projectBrief, type BriefFacts } from './brief.service.ts'

describe('projected brief', () => {
  test('a note keeps the lot, group or evidence it is about, and a blank photo note is left out', () => {
    const { capture, media, descriptor } = notedMedia()
    const input = sessionLeadInputManifest(capture, descriptor, {
      id: 'synthetic-session/1',
      web: { public_pages: false, prefer_datasheets: false },
    })
    // What `readBriefFacts` returns for this batch, whose lot has nothing to search Match for.
    const facts: BriefFacts = {
      instructions: [NOTED_INSTRUCTION],
      questions: [],
      answers: new Map(),
      corrections: [],
      unkeptCorrections: new Set(),
      reexamineReasons: [],
      labels: new Map(media.evidence.map((item) => [item.id, item.label])),
      identities: [],
      matches: [],
      targetContextId: capture.target_context_id,
    }

    const brief = projectBrief(capture, briefScope(input), facts)

    const notes = brief.entries.flatMap((entry) => (entry.kind === 'note' ? [entry] : []))
    assert.deepEqual(
      notes.map((entry) => [entry.note_id, entry.subject_id, entry.group_id, entry.evidence_id]),
      [
        [capture.notes[0].id, null, null, null],
        [NOTED_LOT_NOTE, capture.lots[0].id, null, null],
        [NOTED_INSTRUCTION.id, null, NOTED_INSTRUCTION.groupId, null],
        [NOTED_EVIDENCE_NOTE, null, null, NOTED_EVIDENCE],
      ],
    )
  })
})
