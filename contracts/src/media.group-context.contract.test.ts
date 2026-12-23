import { assert, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import { validate } from './index.ts'
import { assertMediaInputManifest } from './media.ts'

test('bulk moves reject duplicate or empty selection and group context integers stay exact under interpreted validation', () => {
  const id = randomUUID()
  for (const evidence_ids of [[], [id, id]]) {
    assert.throws(() =>
      validate('MediaEdit', {
        expected_revision: '1',
        change: { kind: 'move_many', evidence_ids, group_id: null },
      }),
    )
  }
  const manifest = {
    version: 'media-inputs/3',
    batchId: randomUUID(),
    subjectIds: [],
    attachments: [],
    evidence: [],
    versions: [],
    context: {
      groups: [],
      evidenceNotes: [
        {
          evidenceId: id,
          note: {
            id: randomUUID(),
            version: '9223372036854775807',
            actor_id: randomUUID(),
            created_at: '2026-11-03T00:00:00.000Z',
            text: 'Retained human observation',
          },
        },
      ],
    },
  }
  assertMediaInputManifest(manifest)
  manifest.context.evidenceNotes[0].note.version = '9223372036854775808'
  assert.throws(() => assertMediaInputManifest(manifest))
})

test('interpreted media context matches HTTP Unicode code-point limits', () => {
  const manifest = {
    version: 'media-inputs/3',
    batchId: randomUUID(),
    subjectIds: [],
    attachments: [],
    evidence: [],
    versions: [],
    context: {
      groups: [
        {
          id: randomUUID(),
          label: '😀'.repeat(256),
          note: {
            id: randomUUID(),
            version: '1',
            actor_id: randomUUID(),
            created_at: '2026-11-03T00:00:00.000Z',
            text: '😀'.repeat(8192),
          },
        },
      ],
      evidenceNotes: [],
    },
  }
  assertMediaInputManifest(manifest)
  manifest.context.groups[0].note.text += 'x'
  assert.throws(() => assertMediaInputManifest(manifest))
})

test('only the current media input manifest is accepted, with its context', () => {
  const { context, ...fields } = {
    version: 'media-inputs/3',
    batchId: randomUUID(),
    subjectIds: [],
    attachments: [],
    evidence: [],
    versions: [],
    context: { groups: [], evidenceNotes: [] },
  }
  assert.doesNotThrow(() => assertMediaInputManifest({ ...fields, context }))
  assert.throws(() => assertMediaInputManifest(fields))
  for (const version of ['media-inputs/1', 'media-inputs/2']) {
    assert.throws(() => assertMediaInputManifest({ ...fields, version }))
  }
})
