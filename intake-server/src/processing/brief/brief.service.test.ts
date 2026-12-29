import { assert, describe, expect, test } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import {
  captureSnapshot,
  examineFacts,
  examineIdentity,
  EMPTY_CAPTURE,
  AGENT_LOT,
  OPERATOR_LOT,
} from '@invimport/contracts/testing'
import { briefScope, sessionLeadInputManifest } from '#/processing/session-input.ts'
import {
  NOTED_EVIDENCE,
  NOTED_EVIDENCE_NOTE,
  NOTED_INSTRUCTION,
  NOTED_LOT_NOTE,
  notedMedia,
} from '#test/support/noted-media.ts'
import {
  answerEntry,
  projectBrief,
  questionEntry,
  type BriefFacts,
  type BriefScope,
  type StoredAnswer,
  type StoredQuestion,
} from './brief.service.ts'

describe('brief.service', () => {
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
      dropped: [],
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

  const IDS = {
    batch: '00000000-0000-4000-8000-000000000001',
    partA: '00000000-0000-4000-8000-000000000010',
    lotA: '00000000-0000-4000-8000-000000000020',
    lotB: '00000000-0000-4000-8000-000000000021',
    obsA: '00000000-0000-4000-8000-000000000030',
    obsB: '00000000-0000-4000-8000-000000000031',
    ev1: '00000000-0000-4000-8000-000000000040',
    ver1: '00000000-0000-4000-8000-000000000041',
    job1: '00000000-0000-4000-8000-000000000050',
    q1: '00000000-0000-4000-8000-000000000060',
    q2: '00000000-0000-4000-8000-000000000061',
    ans1: '00000000-0000-4000-8000-000000000070',
    note1: '00000000-0000-4000-8000-000000000080',
    inst1: '00000000-0000-4000-8000-000000000090',
    ctx: '00000000-0000-4000-8000-000000000099',
    actor: '00000000-0000-4000-8000-0000000000aa',
  }

  const baseSnapshot = (): CaptureSnapshotDto =>
    captureSnapshot({
      ...EMPTY_CAPTURE,
      id: IDS.batch,
      source_id: IDS.batch,
      title: 'Bench tray',
      revision: '5',
      archived: false,
      updated_at: '2026-01-01T00:00:00.000Z',
      actor_id: IDS.actor,
      target_context_id: IDS.ctx,
      cursor: { stream_id: IDS.batch, sequence: '1' },
      defaults: {
        location: { mode: 'unset' },
        quantity: { mode: 'unset' },
      },
      notes: [
        {
          id: IDS.note1,
          subject_id: IDS.lotA,
          text: 'Check package code',
          actor_id: IDS.actor,
          producer: 'human',
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ],
      parts: [
        {
          id: IDS.partA,
          label: '10k 0603',
          revision: '1',
          choice: { mode: 'unset' },
        },
      ],
      lots: [
        {
          ...OPERATOR_LOT,
          id: IDS.lotA,
          label: 'Packet A',
          revision: '2',
          contribution_key: IDS.lotA,
          operator_edited: true,
          part_subject_id: IDS.partA,
          quantity: { mode: 'set', value: '10' },
          location: { mode: 'inherit' },
          reexamine: true,
          observation_set_version: '1',
          evidence_observation_ids: [IDS.obsA],
        },
        {
          ...AGENT_LOT,
          id: IDS.lotB,
          label: 'Packet B',
          revision: '1',
          contribution_key: IDS.lotB,
          part_subject_id: null,
          quantity: { mode: 'unset' },
          location: { mode: 'inherit' },
          evidence_observation_ids: [IDS.obsB],
        },
      ],
      observations: [],
      evidence_observations: [
        {
          id: IDS.obsA,
          evidence_version_id: IDS.ver1,
          page: 1,
          region: {
            kind: 'pixels',
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            source_width: 400,
            source_height: 300,
          },
          readings: { markings: ['103'] },
          visible_count: null,
          supersedes_observation_id: null,
          origin: 'agent',
          agent_session_id: null,
          operator_edited: false,
          lot_id: IDS.lotA,
          suggested_lot_ids: [],
          status: 'active',
          revision: '1',
        },
        {
          id: IDS.obsB,
          evidence_version_id: IDS.ver1,
          page: 1,
          region: {
            kind: 'pixels',
            x: 100,
            y: 0,
            width: 100,
            height: 100,
            source_width: 400,
            source_height: 300,
          },
          readings: { markings: ['472'] },
          visible_count: null,
          supersedes_observation_id: null,
          origin: 'agent',
          agent_session_id: null,
          operator_edited: false,
          lot_id: IDS.lotB,
          suggested_lot_ids: [],
          status: 'active',
          revision: '1',
        },
      ],
    })

  const emptyFacts = (): BriefFacts => ({
    instructions: [{ id: IDS.inst1, groupId: null, text: 'Prefer datasheets' }],
    questions: [],
    answers: new Map(),
    corrections: [],
    unkeptCorrections: new Set(),
    reexamineReasons: [],
    labels: new Map([[IDS.ev1, 'Top photo']]),
    identities: [],
    matches: [],
    dropped: [],
    targetContextId: IDS.ctx,
  })

  const baseScope = (overrides: Partial<BriefScope> = {}): BriefScope => ({
    stage: 'examine',
    lotId: null,
    versions: [
      {
        evidenceId: IDS.ev1,
        versionId: IDS.ver1,
        digest: 'a'.repeat(64),
        mediaType: 'image/jpeg',
      },
    ],
    mediaContext: { groups: [], evidenceNotes: [] },
    pinnedProposalIds: [],
    web: { public_pages: false, prefer_datasheets: true },
    ...overrides,
  })

  test('projects deterministic Examine briefs with capped reexamine reasons and valid sections', () => {
    const facts = emptyFacts()
    facts.reexamineReasons = Array.from({ length: 105 }, (_, i) => ({
      lotId: IDS.lotA,
      reason: 'observation_edited' as const,
      observationId: IDS.obsA,
      revision: String(i + 1),
    }))
    const first = projectBrief(baseSnapshot(), baseScope(), facts)
    const second = projectBrief(baseSnapshot(), baseScope(), facts)
    assert.strictEqual(canonicalRecord(first), canonicalRecord(second))
    assert.strictEqual(
      first.sections.reduce((sum, s) => sum + s.count, 0),
      first.entries.length,
    )
    const lotA = first.entries.find((e) => e.kind === 'lot' && e.lot_id === IDS.lotA)
    assert.ok(lotA && lotA.kind === 'lot')
    assert.strictEqual(lotA.reexamine_reasons.length, 100)
    assert.strictEqual(lotA.reexamine_reasons_omitted, 5)
  })

  test('scopes Images briefs to the lot, filters asked questions by stage fields, and emits keep_out', () => {
    const qImages: StoredQuestion = {
      id: IDS.q1,
      jobId: IDS.job1,
      subjectId: IDS.lotA,
      fields: ['images'],
      state: 'answered',
      view: {
        title: 'Crop front?',
        reason: 'Need crop confirmation',
        steps: [{ id: 's1', prompt: 'Front?', assumption: 'Yes', answer: { kind: 'text' } }],
      },
    }
    const qResearchOnly: StoredQuestion = {
      id: IDS.q2,
      jobId: IDS.job1,
      subjectId: IDS.lotA,
      fields: ['research'],
      state: 'open',
      view: {
        title: 'Datasheet?',
        reason: 'Need datasheet link',
        steps: [{ id: 's1', prompt: 'URL?', assumption: 'None', answer: { kind: 'text' } }],
      },
    }
    const ans: StoredAnswer = {
      questionId: IDS.q1,
      answerId: IDS.ans1,
      actorId: IDS.actor,
      answeredAt: '2026-01-01T00:01:00.000Z',
      steps: [{ step_id: 's1', prompt: 'Front?', value: 'Yes' }],
    }
    const facts = emptyFacts()
    facts.questions = [qImages, qResearchOnly]
    facts.answers = new Map([[IDS.q1, ans]])
    facts.unkeptCorrections = new Set([IDS.obsA])

    const brief = projectBrief(
      baseSnapshot(),
      baseScope({ stage: 'images', lotId: IDS.lotA, stepGuidance: 'Crop tightly' }),
      facts,
    )
    const asked = brief.entries.filter((e) => e.kind === 'question')
    assert.deepEqual(
      asked.map((e) => e.question_id),
      [IDS.q1],
    )
    const keepOuts = brief.entries.filter((e) => e.kind === 'keep_out')
    assert.deepEqual(
      keepOuts.map((e) => e.lot_id),
      [IDS.lotB],
    )
    assert.ok(brief.entries.some((e) => e.kind === 'step_guidance'))
    assert.ok(brief.entries.some((e) => e.kind === 'answer' && e.answer_id === IDS.ans1))
    assert.ok(brief.entries.some((e) => e.kind === 'correction' && e.earlier_known === false))

    assert.strictEqual(answerEntry(qImages, ans).answer_id, IDS.ans1)
    assert.strictEqual(questionEntry(qImages, facts.answers).answer_id, IDS.ans1)
    assert.strictEqual(questionEntry(qResearchOnly, facts.answers).answer_id, null)
  })

  test('projects Research briefs with pinned identities, current facts, and target-context vocabulary', () => {
    const obsCatId = '00000000-0000-4000-8000-000000000101'
    const obsOtherId = '00000000-0000-4000-8000-000000000102'
    const otherCtx = '00000000-0000-4000-8000-000000000103'
    const identityProposalId = '00000000-0000-4000-8000-000000000104'
    const factsProposalId = '00000000-0000-4000-8000-000000000105'
    const snap = baseSnapshot()
    snap.observations = [
      {
        id: obsCatId,
        target_context_id: IDS.ctx,
        model: 'category',
        pk: '81',
        label: 'Resistors',
        observed_at: '2026-01-01T00:00:00.000Z',
      },
      {
        id: obsOtherId,
        target_context_id: otherCtx,
        model: 'category',
        pk: '82',
        label: 'Other Context',
        observed_at: '2026-01-01T00:00:00.000Z',
      },
    ]
    const photoSource = {
      kind: 'media_version' as const,
      evidence_id: IDS.ev1,
      version_id: IDS.ver1,
      sha256: 'a'.repeat(64),
    }
    const obsSource = { kind: 'evidence_observation' as const, evidence_observation_id: IDS.obsA }
    const obsReliance = { ...obsSource, revision: '1' }
    const observationSet = { kind: 'observation_set' as const, lot_id: IDS.lotA, version: '1' }
    const identityProposal = examineIdentity({
      subject_id: IDS.lotA,
      sources: [photoSource],
      relies_on: { fields: ['identity'], sources: [photoSource, observationSet, obsReliance] },
      markings: [{ observation_id: IDS.obsA, text: ['103'] }],
      candidates: [{ mpn: 'RC0603FR-0710KL', confidence: 'high', sources: [obsSource] }],
    })
    const factsProposal = examineFacts({
      subject_id: IDS.lotA,
      sources: [photoSource],
      relies_on: { fields: ['quantity'], sources: [photoSource, observationSet, obsReliance] },
      quantity: {
        value: '10',
        basis: 'Counted in the photo.',
        confidence: 'high',
        sources: [obsSource],
      },
    })
    const facts = emptyFacts()
    facts.identities = [
      {
        proposalId: identityProposalId,
        stale: false,
        proposal: identityProposal,
      },
    ]
    facts.facts = {
      proposalId: factsProposalId,
      stale: true,
      proposal: factsProposal,
    }

    const brief = projectBrief(
      snap,
      baseScope({ stage: 'research', lotId: IDS.lotA, pinnedProposalIds: [identityProposalId] }),
      facts,
    )
    assert.deepEqual(
      brief.sections.map((s) => s.name),
      ['batch', 'human', 'asked', 'evidence', 'match', 'identity', 'observations', 'vocabulary'],
    )
    const identitySection = brief.sections.find((s) => s.name === 'identity')
    assert.strictEqual(identitySection?.count, 2)
    const vocabSection = brief.sections.find((s) => s.name === 'vocabulary')
    assert.strictEqual(vocabSection?.count, 1)

    const identityEntries = brief.entries.filter((e) => e.kind === 'identity' || e.kind === 'facts')
    assert.deepEqual(identityEntries, [
      {
        kind: 'identity',
        proposal_id: identityProposalId,
        stale: false,
        proposal: identityProposal,
      },
      {
        kind: 'facts',
        proposal_id: factsProposalId,
        stale: true,
        proposal: factsProposal,
      },
    ])
    const vocabEntries = brief.entries.filter((e) => e.kind === 'vocabulary')
    assert.deepEqual(vocabEntries, [
      {
        kind: 'vocabulary',
        reference: {
          observation_id: obsCatId,
          target_context_id: IDS.ctx,
          model: 'category',
          pk: '81',
        },
        label: 'Resistors',
      },
    ])
  })

  test('refuses a missing lot scope with subject_not_found', () => {
    expect(() =>
      projectBrief(
        baseSnapshot(),
        baseScope({ stage: 'research', lotId: '00000000-0000-4000-8000-000000009999' }),
        emptyFacts(),
      ),
    ).toThrow(/subject_not_found/)
  })
})
