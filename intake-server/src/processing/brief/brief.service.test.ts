import { assert, describe, test } from 'vitest'
import type { MediaInputContextDto } from '@invimport/contracts/media'
import { manualInputFixture } from '#test/support/processing-input.ts'
import { projectBrief, type BriefFacts, type BriefScope } from './brief.service.ts'

describe('projected brief', () => {
  const GROUP = '10000000-0000-4000-8000-000000000001'
  const EVIDENCE = '20000000-0000-4000-8000-000000000002'
  const GROUP_NOTE = '30000000-0000-4000-8000-000000000003'
  const EVIDENCE_NOTE = '40000000-0000-4000-8000-000000000004'
  const BLANK_NOTE = '50000000-0000-4000-8000-000000000005'

  const NO_FACTS: BriefFacts = {
    instructions: [],
    questions: [],
    answers: new Map(),
    corrections: [],
    unkeptCorrections: new Set(),
    reexamineReasons: [],
    labels: new Map(),
    identities: [],
    matches: [],
    targetContextId: '60000000-0000-4000-8000-000000000006',
  }

  function leadScope(mediaContext: MediaInputContextDto): BriefScope {
    return {
      stage: 'examine',
      lotId: null,
      versions: [],
      mediaContext,
      pinnedProposalIds: [],
      web: { public_pages: false, prefer_datasheets: false },
    }
  }

  test('a note keeps the group or evidence it is about, and a blank one is left out', () => {
    const snapshot = manualInputFixture()
    const note = (id: string, text: string) => ({
      id,
      version: '1',
      text,
      actor_id: snapshot.actor_id,
      created_at: '2026-11-01T00:00:00Z',
    })
    const scope = leadScope({
      groups: [
        { id: GROUP, label: 'Bag 1', note: note(GROUP_NOTE, 'All from one reel.') },
        { id: EVIDENCE, label: 'Bag 2' },
      ],
      evidenceNotes: [
        { evidenceId: EVIDENCE, note: note(EVIDENCE_NOTE, 'Blurred label.') },
        { evidenceId: GROUP, note: note(BLANK_NOTE, '  ') },
      ],
    })

    const notes = projectBrief(snapshot, scope, NO_FACTS).entries.flatMap((entry) =>
      entry.kind === 'note' ? [entry] : [],
    )

    assert.deepEqual(
      notes.map((entry) => [entry.note_id, entry.subject_id, entry.group_id, entry.evidence_id]),
      [
        [snapshot.notes[0].id, snapshot.lots[0].id, null, null],
        [GROUP_NOTE, null, GROUP, null],
        [EVIDENCE_NOTE, null, null, EVIDENCE],
      ],
    )
  })
})
