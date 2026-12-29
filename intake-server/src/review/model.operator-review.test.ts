import { assert, test, describe, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  lotLocationGroups,
  validate,
  type CaptureSnapshotDto,
  type MediaSnapshotDto,
} from '@invimport/contracts'
import { captureNote, EMPTY_CAPTURE, OPERATOR_LOT } from '@invimport/contracts/testing'
import { canonical } from '@invimport/contracts/json'
import { materialize, unresolvedWarnings, usesLocationDraft } from '#/review/model.ts'
import { scopeMediaInputs } from '#/media/inputs.service.ts'
import { decodedPhoto } from '#test/support/noted-media.ts'
import {
  EMPTY_REVIEW_CONTEXT,
  type CaptureReviewContext,
  type IssueDispositionRecord,
} from '#/capture/review-context.service.ts'

describe('operator-review-model', () => {
  const context = randomUUID()

  function observation(model: 'part' | 'location', pk: string) {
    return {
      id: randomUUID(),
      model,
      pk,
      target_context_id: context,
      label: `${model} ${pk}`,
      observed_at: '2026-11-02T00:00:00.000Z',
    }
  }

  function reference(value: ReturnType<typeof observation>) {
    return {
      mode: 'set' as const,
      value: {
        observation_id: value.id,
        target_context_id: context,
        model: value.model,
        pk: value.pk,
      },
    }
  }

  /** Two lots share Part P; lot A has a human note, lot B has only an empty note. */
  function snapshot(): CaptureSnapshotDto {
    const actor = randomUUID()
    const partP = randomUUID()
    const partQ = randomUUID()
    const lotA = randomUUID()
    const lotB = randomUUID()
    const part29 = observation('part', '29')
    const location43 = observation('location', '43')
    const value: CaptureSnapshotDto = {
      ...EMPTY_CAPTURE,
      id: randomUUID(),
      source_id: randomUUID(),
      title: 'Bench bag',
      revision: '9007199254740993',
      archived: false,
      updated_at: '2026-11-02T00:00:00.000Z',
      actor_id: actor,
      target_context_id: context,
      defaults: { quantity: { mode: 'unset' }, location: reference(location43) },
      parts: [
        { id: partP, label: 'Resistor', revision: '2', choice: reference(part29) },
        { id: partQ, label: 'Resistor again', revision: '2', choice: reference(part29) },
      ],
      lots: [
        {
          ...OPERATOR_LOT,
          id: lotA,
          label: 'Packet A',
          revision: '2',
          contribution_key: randomUUID(),
          part_subject_id: partP,
          quantity: { mode: 'set', value: '17.000001' },
          location: { mode: 'inherit' },
        },
        {
          ...OPERATOR_LOT,
          id: lotB,
          label: 'Packet B',
          revision: '2',
          contribution_key: randomUUID(),
          part_subject_id: partP,
          quantity: { mode: 'set', value: '23' },
          location: { mode: 'clear' },
        },
      ],
      notes: [
        captureNote({ id: randomUUID(), actor_id: actor }),
        {
          id: randomUUID(),
          subject_id: lotA,
          text: '17 counted pieces.',
          actor_id: actor,
          created_at: '2026-11-02T00:00:00.000Z',
          producer: 'human',
        },
        {
          id: randomUUID(),
          subject_id: lotB,
          text: '   ',
          actor_id: actor,
          created_at: '2026-11-02T00:00:00.000Z',
          producer: 'human',
        },
      ],
      observations: [part29, location43],
      cursor: { stream_id: randomUUID(), sequence: '4' },
    }
    validate('CaptureSnapshot', value)
    return value
  }

  function contextWith(overrides: Partial<CaptureReviewContext>): CaptureReviewContext {
    return { ...EMPTY_REVIEW_CONTEXT, ...overrides }
  }

  function disposition(subjectId: string, code: string, digest: string): IssueDispositionRecord {
    return {
      id: randomUUID(),
      subjectId,
      code,
      dependencyDigest: digest,
      reason: 'Counted from the bench bag; no packet label exists.',
      actorId: randomUUID(),
      createdAt: '2026-11-02T00:00:00.000Z',
    }
  }

  test('a subject without dispositions, lineage or media is wrapped, with each absent part written', () => {
    const capture = snapshot()
    const [lotA] = capture.lots
    const material = materialize(capture, [lotA.id])
    const document = (subjectId: string | null) => {
      const subject = material.subjects.find((value) => value.subjectId === subjectId)!
      const text = subject.bytes.toString('utf8')
      assert.strictEqual(canonical(JSON.parse(text)), text)
      return JSON.parse(text)
    }

    const lot = document(lotA.id)
    assert.deepEqual(Object.keys(lot), ['dispositions', 'facts', 'predecessorLotIds', 'version'])
    assert.strictEqual(lot.version, 'manual-subject-review/3')
    assert.deepEqual([lot.dispositions, lot.predecessorLotIds], [[], []])
    assert.strictEqual(lot.facts.version, 'manual-lot-review/3')
    assert.strictEqual(lot.facts.effectiveQuantity.value, '17.000001')
    assert.deepEqual(lot.facts.captureContext, [])
    for (const field of ['stageInputs', 'mediaDigest', 'supplierDraft', 'locationSource']) {
      assert.isNull(lot.facts[field], field)
    }
    // The key's presence marks a lot that takes the draft location, so it is absent, not null.
    assert.notProperty(lot.facts, 'locationDraft')

    const part = document(lotA.part_subject_id)
    assert.strictEqual(part.facts.version, 'manual-part-review/2')
    assert.deepEqual([part.facts.captureContext, part.facts.mediaDigest], [[], null])

    const selection = JSON.parse(material.bytes.toString('utf8'))
    assert.strictEqual(selection.version, 'manual-selection/3')
    assert.deepEqual(selection.records, { locations: [], companies: [] })
  })

  test('an inherited location names the Part or groups it came from; other sources do not', () => {
    const capture = snapshot()
    const [lotA, lotB] = capture.lots
    const [partP] = capture.parts
    const assigned = capture.defaults.location
    assert.ok(assigned.mode === 'set')
    const group = randomUUID()
    // One photo of lot A, in the group: its lot digest, linked subject and groups all come from it.
    const media: MediaSnapshotDto = {
      batch_id: capture.id,
      revision: '5',
      evidence: [decodedPhoto(1, { group_id: group, linked_subject_ids: [lotA.id] })],
      attachments: [],
      groups: [{ id: group, label: 'Bag 1' }],
      derivations: [],
    }
    validate('MediaSnapshot', media)
    const sourceOf = (lotId: string) => {
      const inputs = scopeMediaInputs(media, [lotId])
      const digests = new Map(
        inputs.versions.length ? [[lotId, inputs.digest.toString('hex')]] : [],
      )
      const material = materialize(
        capture,
        [lotId],
        digests,
        EMPTY_REVIEW_CONTEXT,
        new Set([lotA.id]),
        lotLocationGroups(media.evidence),
      )
      const review = material.subjects.find((value) => value.subjectId === lotId)!
      return JSON.parse(review.bytes.toString('utf8')).facts.locationSource
    }

    assert.isNull(sourceOf(lotA.id))

    capture.group_locations = [{ group_id: group, version: '5', location: assigned }]
    assert.deepEqual(sourceOf(lotA.id), { scope: 'group', groupIds: [group] })

    partP.location = assigned
    assert.deepEqual(sourceOf(lotA.id), { scope: 'part' })
    // Lot B clears its own location, which outranks its Part's.
    assert.isNull(sourceOf(lotB.id))
  })

  test('only a lot that inherits the new-location draft reads as using it', () => {
    const capture = snapshot()
    const [lotA, lotB] = capture.lots
    const provenance = {
      version: capture.revision,
      actor_id: capture.actor_id,
      created_at: '2026-11-02T00:00:00.000Z',
    }
    const draftId = randomUUID()
    capture.defaults.location = { mode: 'unset' }
    capture.reference_drafts = [
      {
        draft_id: draftId,
        kind: 'location',
        value: { name: 'Drawer 4', description: '', parent: null },
        ...provenance,
      },
    ]
    capture.settings_intent = {
      value: {
        supplier: { absent: false, selection: { mode: 'unset' } },
        order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
        shared_tags: { manual: [], auto: false },
      },
      default_location_draft: draftId,
      ...provenance,
    }
    validate('CaptureSnapshot', capture)

    const material = materialize(capture, [lotA.id, lotB.id])
    const reads = (lotId: string) =>
      usesLocationDraft(material.subjects.find((value) => value.subjectId === lotId)!.bytes)

    assert.strictEqual(reads(lotA.id), true)
    assert.strictEqual(reads(lotB.id), false)
  })

  test('a retained review without facts is refused rather than read as using no draft', () => {
    for (const review of ['null', '{}', '{"facts":null}', '{"facts":"text"}']) {
      expect(() => usesLocationDraft(Buffer.from(review))).toThrow(
        expect.objectContaining({ code: 'retained_preparation_corrupt', statusCode: 409 }),
      )
    }
  })

  test('an empty note is not supporting evidence; a human note, Part note or predecessor note is', () => {
    const capture = snapshot()
    const [lotA, lotB] = capture.lots

    const noEvidence = materialize(capture, [lotB.id]).warnings.map((value) => value.code)
    assert.ok(noEvidence.includes('no_supporting_evidence'))
    const supported = materialize(capture, [lotA.id]).warnings.map((value) => value.code)
    assert.ok(!supported.includes('no_supporting_evidence'))

    const withPredecessor = contextWith({ predecessors: new Map([[lotB.id, [lotA.id]]]) })
    const inherited = materialize(capture, [lotB.id], new Map(), withPredecessor)
    assert.ok(!inherited.warnings.some((value) => value.code === 'no_supporting_evidence'))

    const digests = new Map([[lotB.id, 'ab'.repeat(32)]])
    const withMedia = (subjects: string[]) =>
      materialize(capture, [lotB.id], digests, undefined, new Set(subjects)).warnings.some(
        (value) => value.code === 'no_supporting_evidence',
      )
    assert.ok(!withMedia([lotB.id]))
    // A cleared attachment leaves retained inputs, but no media that supports the lot.
    assert.ok(withMedia([]))
  })

  test('a duplicate existing-Part choice warns only while the other proposal has an active lot', () => {
    const capture = snapshot()
    const [lotA, lotB] = capture.lots
    const [partP, partQ] = capture.parts

    const unused = materialize(capture, [lotA.id])
    assert.ok(!unused.warnings.some((value) => value.code === 'possible_duplicate_part'))

    lotB.part_subject_id = partQ.id
    const duplicated = materialize(capture, [lotA.id])
    const warning = duplicated.warnings.find((value) => value.code === 'possible_duplicate_part')
    assert.strictEqual(warning?.subjectId, partP.id)

    const retired = contextWith({ retiredLotIds: new Set([lotB.id]) })
    const afterRetirement = materialize(capture, [lotA.id], new Map(), retired)
    assert.ok(!afterRetirement.warnings.some((value) => value.code === 'possible_duplicate_part'))
  })

  test('a current dismissal is sealed, changes the review digest and goes stale with the facts', () => {
    const capture = snapshot()
    const lotB = capture.lots[1]
    const raised = materialize(capture, [lotB.id])
    const warning = raised.warnings.find((value) => value.code === 'no_supporting_evidence')!
    assert.strictEqual(unresolvedWarnings(raised).length, 1)

    const dismissed = contextWith({
      dispositions: new Map([[lotB.id, [disposition(lotB.id, warning.code, warning.factDigest)]]]),
    })
    const resolved = materialize(capture, [lotB.id], new Map(), dismissed)
    const subject = resolved.subjects.find((value) => value.subjectId === lotB.id)!
    const sealed = JSON.parse(subject.bytes.toString('utf8'))

    assert.strictEqual(unresolvedWarnings(resolved).length, 0)
    assert.strictEqual(sealed.version, 'manual-subject-review/3')
    assert.strictEqual(sealed.dispositions[0].code, 'no_supporting_evidence')
    assert.strictEqual(subject.factDigest.toString('hex'), warning.factDigest)
    const undismissed = raised.subjects.find((value) => value.subjectId === lotB.id)!
    assert.ok(!subject.digest.equals(undismissed.digest))
    assert.ok(subject.factDigest.equals(undismissed.factDigest))

    lotB.quantity = { mode: 'set', value: '24' }
    const changed = materialize(capture, [lotB.id], new Map(), dismissed)
    assert.strictEqual(unresolvedWarnings(changed).length, 1)
    assert.notStrictEqual(changed.warnings[0].factDigest, warning.factDigest)
  })

  test('a retired lot is blocking and produces no subject dependency or effect', () => {
    const capture = snapshot()
    const lotA = capture.lots[0]
    const retired = contextWith({ retiredLotIds: new Set([lotA.id]) })
    const material = materialize(capture, [lotA.id], new Map(), retired)

    assert.deepEqual(
      material.issues.map((value) => value.code),
      ['lot_retired'],
    )
    assert.strictEqual(material.subjects.length, 0)
    assert.strictEqual(material.effects.length, 0)
  })

  test('an excluded lot is blocking with its reason and produces no subject dependency or effect', () => {
    const capture = snapshot()
    const lotA = capture.lots[0]
    Object.assign(lotA, { excluded: { reason: 'Bent leads', at: '2026-11-08T05:00:00.000Z' } })
    const material = materialize(capture, [lotA.id], new Map())

    assert.deepEqual(
      material.issues.map((value) => [value.code, value.message]),
      [['lot_excluded', 'Excluded: Bent leads. Include it again to add it.']],
    )
    assert.strictEqual(material.subjects.length, 0)
    assert.strictEqual(material.effects.length, 0)
  })

  test('an excluded lot’s issue fits its contract even with the longest reason', () => {
    const capture = snapshot()
    const lotA = capture.lots[0]
    Object.assign(lotA, { excluded: { reason: 'x'.repeat(500), at: '2026-11-08T05:00:00.000Z' } })
    const material = materialize(capture, [lotA.id], new Map())
    const message = material.issues[0].message
    assert.ok(Array.from(message).length <= 256, `${Array.from(message).length}`)
    assert.match(message, /^Excluded: x+…\. Include it again to add it\.$/)
  })

  test('lineage alone changes the review bytes, so a successor review never matches its predecessor', () => {
    const capture = snapshot()
    const [lotA, lotB] = capture.lots
    const plain = materialize(capture, [lotB.id])
    const succeeded = materialize(
      capture,
      [lotB.id],
      new Map(),
      contextWith({ predecessors: new Map([[lotB.id, [lotA.id]]]) }),
    )
    const before = plain.subjects.find((value) => value.subjectId === lotB.id)!
    const after = succeeded.subjects.find((value) => value.subjectId === lotB.id)!

    assert.ok(!before.bytes.equals(after.bytes))
    assert.deepEqual(JSON.parse(after.bytes.toString('utf8')).predecessorLotIds, [lotA.id])
  })

  test('an AI lot needs its own quantity before approval, even when the batch default is set', () => {
    const capture = snapshot()
    const [lotA] = capture.lots
    const withDefault = {
      ...capture,
      defaults: { ...capture.defaults, quantity: { mode: 'set' as const, value: '1' } },
    }
    const agentLot = {
      ...lotA,
      quantity: { mode: 'inherit' as const },
      origin: 'agent' as const,
      agent_session_id: randomUUID(),
      estimated_quantity: '500',
      quantity_basis: 'label · one photo',
    }
    const inherited = materialize({ ...withDefault, lots: [agentLot, ...capture.lots.slice(1)] }, [
      lotA.id,
    ])
    assert.ok(inherited.issues.some((issue) => issue.code === 'quantity_required'))
    // The same lot from the operator inherits the default as before.
    const operatorLot = { ...lotA, quantity: { mode: 'inherit' as const } }
    const human = materialize({ ...withDefault, lots: [operatorLot, ...capture.lots.slice(1)] }, [
      lotA.id,
    ])
    assert.ok(!human.issues.some((issue) => issue.code === 'quantity_required'))
  })
})
