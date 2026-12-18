import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { CaptureSnapshotDto, MediaSnapshotDto } from '@invimport/contracts'
import { canonicalMedia } from '#/media/encoding.service.ts'
import { scopeMediaInputs } from '#/media/inputs.service.ts'
import { sha256 } from '#/db/authority.ts'
import { processingSubjectScope, sessionCaptureFields } from '#/processing/model.ts'
import { manualInputFixture } from '#test/support/processing-input.ts'

useSystemClock()

describe('session capture fields', () => {
  function descriptor(
    snapshot: CaptureSnapshotDto,
    subjectId: string,
    changes: Record<string, unknown> = {},
  ) {
    const manifest = canonicalMedia({
      version: 'media-inputs/1',
      batchId: snapshot.id,
      subjectIds: processingSubjectScope(snapshot, subjectId),
      evidence: [],
      attachments: [],
      versions: [],
      ...changes,
    })
    return { manifest, sha256: sha256(Buffer.from(manifest)).toString('hex') }
  }

  function sharedPart(base: CaptureSnapshotDto) {
    const partId = randomUUID()
    return {
      ...base,
      parts: [{ id: partId, label: 'Shared', revision: '1', choice: { mode: 'unset' as const } }],
      lots: base.lots.map((lot) => ({ ...lot, part_subject_id: partId })),
    }
  }

  test("a lot's fields carry its own note and batch identity, and an unknown subject is refused", () => {
    const capture = manualInputFixture()
    const subjectId = capture.lots[0].id

    const fields = sessionCaptureFields(capture, subjectId, descriptor(capture, subjectId))

    assert.strictEqual(fields.batch_id, capture.id)
    assert.strictEqual(fields.capture_revision, '12')
    assert.deepEqual(
      fields.notes.map((note) => note.text),
      ['Human counted 17.000001 units.'],
    )
    assert.strictEqual(fields.linked_part, null)
    const stranger = randomUUID()
    assert.throws(
      () => sessionCaptureFields(capture, stranger, descriptor(capture, subjectId)),
      /subject_not_found/,
    )
  })

  test('media of another version, with a Part attachment or bound elsewhere is refused', () => {
    const capture = manualInputFixture()
    const subjectId = capture.lots[0].id

    assert.throws(
      () =>
        sessionCaptureFields(
          capture,
          subjectId,
          descriptor(capture, subjectId, { version: 'media-inputs/2' }),
        ),
      /unsupported_processing_input/,
    )
    const withPartAttachment = scopeMediaInputs(
      {
        batch_id: capture.id,
        revision: '2',
        evidence: [
          {
            id: randomUUID(),
            label: 'Datasheet',
            group_id: null,
            linked_subject_ids: [subjectId],
            versions: [],
            note: {
              id: randomUUID(),
              version: '1',
              text: 'Keep with the Part',
              actor_id: capture.actor_id,
              created_at: '2026-11-03T00:00:00.000Z',
            },
          },
        ],
        groups: [],
        attachments: [
          {
            id: randomUUID(),
            subject_id: subjectId,
            mode: 'selected',
            version_id: randomUUID(),
            destination: 'part_attachment',
          },
        ],
        derivations: [],
      },
      processingSubjectScope(capture, subjectId),
    )
    assert.include(withPartAttachment.bytes.toString(), '"version":"media-inputs/3"')
    assert.throws(
      () =>
        sessionCaptureFields(capture, subjectId, {
          manifest: withPartAttachment.bytes.toString(),
          sha256: withPartAttachment.digest.toString('hex'),
        }),
      /^unsupported_processing_input$/,
    )
    assert.throws(
      () =>
        sessionCaptureFields(
          capture,
          subjectId,
          descriptor(capture, subjectId, { batchId: randomUUID() }),
        ),
      /processing_media_binding_invalid/,
    )
    assert.throws(
      () =>
        sessionCaptureFields(
          capture,
          subjectId,
          descriptor(capture, subjectId, { subjectIds: [randomUUID()] }),
        ),
      /processing_media_binding_invalid/,
    )
  })

  test('group and photo notes join the notes verbatim, and a blank one is left out', () => {
    const capture = manualInputFixture()
    const subjectId = capture.lots[0].id
    const groupId = randomUUID()
    const note = {
      id: randomUUID(),
      version: '2',
      text: 'Front and back of one packet',
      actor_id: capture.actor_id,
      created_at: '2026-11-03T00:00:00.000Z',
    }
    const evidence = (label: string, text: string) => ({
      id: randomUUID(),
      label,
      group_id: groupId,
      linked_subject_ids: [subjectId],
      versions: [],
      note: { ...note, id: randomUUID(), text },
    })
    const snapshot: MediaSnapshotDto = {
      batch_id: capture.id,
      revision: '2',
      evidence: [evidence('Packet', 'Label side'), evidence('Back', ' \n ')],
      groups: [{ id: groupId, label: 'Keep together', note }],
      attachments: [],
      derivations: [],
    }
    const scoped = scopeMediaInputs(snapshot, processingSubjectScope(capture, subjectId))

    const fields = sessionCaptureFields(capture, subjectId, {
      manifest: scoped.bytes.toString(),
      sha256: scoped.digest.toString('hex'),
    })

    assert.deepEqual(
      fields.notes.map((item) => item.text),
      ['Human counted 17.000001 units.', 'Front and back of one packet', 'Label side'],
    )
    assert.deepEqual(
      fields.notes.slice(1).map((item) => [item.subject_id, item.producer]),
      [
        [null, 'human'],
        [null, 'human'],
      ],
    )
  })

  test('a lot with no photo needs a note that says something, and requested automation is not one', () => {
    const base = manualInputFixture()
    const subjectId = base.lots[0].id
    const automated = {
      ...base,
      notes: [],
      settings_intent: {
        value: {
          supplier: { absent: false, selection: { mode: 'unset' as const } },
          order: { reference: { mode: 'auto' as const }, purchase_date: { mode: 'auto' as const } },
          shared_tags: { manual: [], auto: true },
        },
        default_location_draft: null,
        version: '2',
        actor_id: base.actor_id,
        created_at: '2026-11-05T00:00:00Z',
      },
    } as CaptureSnapshotDto
    const blank = structuredClone(base)
    blank.notes[0].text = ' \n '

    assert.throws(
      () => sessionCaptureFields(blank, subjectId, descriptor(blank, subjectId)),
      /retained_evidence_required/,
    )
    assert.throws(
      () => sessionCaptureFields(automated, subjectId, descriptor(automated, subjectId)),
      /retained_evidence_required/,
    )
    const noted = { ...automated, notes: base.notes }
    const fields = sessionCaptureFields(noted, subjectId, descriptor(noted, subjectId))
    const requested = fields.notes.filter((note) =>
      note.text.includes('Shared part tags: Auto requested'),
    )
    assert.strictEqual(requested.length, 1)
    assert.strictEqual(requested[0].subject_id, null)
  })

  test("a linked Part's location assignment stays out, and its revision stays in", () => {
    const input = sharedPart(manualInputFixture())
    const subjectId = input.lots[0].id
    const revised = {
      ...input,
      parts: input.parts.map((part) => ({ ...part, revision: '2' })),
    }
    const assigned = {
      ...revised,
      parts: revised.parts.map((part) => ({ ...part, location: { mode: 'clear' as const } })),
    }
    const fieldsOf = (snapshot: CaptureSnapshotDto) =>
      sessionCaptureFields(snapshot, subjectId, descriptor(snapshot, subjectId))

    const fields = fieldsOf(assigned)

    assert.strictEqual(fields.linked_part && 'location' in fields.linked_part, false)
    assert.deepEqual(fields, fieldsOf(revised))
    assert.notDeepEqual(fields, fieldsOf(input))
  })

  test('only Part and location observations are kept, without their mapping', () => {
    const capture = manualInputFixture()
    const subjectId = capture.lots[0].id
    const observed = {
      target_context_id: capture.target_context_id,
      observed_at: '2026-11-01T00:00:00Z',
    }
    capture.observations.push(
      { ...observed, id: randomUUID(), model: 'category', pk: '9', label: 'Resistors' },
      {
        ...observed,
        id: randomUUID(),
        model: 'part',
        mapping: { kind: 'category' },
        pk: '8',
        label: 'Known',
      },
    )

    const fields = sessionCaptureFields(capture, subjectId, descriptor(capture, subjectId))

    assert.deepEqual(
      fields.observations.map((observation) => [observation.model, observation.pk]),
      [['part', '8']],
    )
    assert.strictEqual('mapping' in fields.observations[0], false)
  })

  test('the thousandth note fits and one more is a typed capacity refusal', () => {
    const capture = manualInputFixture()
    const subjectId = capture.lots[0].id
    const many = (count: number) =>
      Array.from({ length: count }, () => ({
        ...capture.notes[0],
        id: randomUUID(),
        text: 'a',
        subject_id: null,
      }))
    const full = { ...capture, notes: many(1000) }
    const over = { ...capture, notes: many(1001) }

    const fields = sessionCaptureFields(full, subjectId, descriptor(full, subjectId))

    assert.strictEqual(fields.notes.length, 1000)
    assert.throws(
      () => sessionCaptureFields(over, subjectId, descriptor(over, subjectId)),
      /processing_input_capacity/,
    )
  })
})
