import { assert, describe, test } from 'vitest'
import {
  validate,
  type ProcessingInputV7Dto,
  type SealedMatchDto,
  type SessionBriefDto,
  type StageProposalDto,
} from '@invimport/contracts'
import { briefPages, sealBrief } from '#/processing/brief/brief-pages.service.ts'
import { canonicalMedia } from '#/media/encoding.service.ts'
import { automationIntentNotes } from '#/capture/context-input.ts'
import { sha256 } from '#/db/authority.ts'
import { processingSubjectScope } from '#/processing/model.ts'
import { sealedMatchFor } from '#/processing/match-outcome.ts'
import {
  sessionLeadInputManifest,
  sessionLotInputManifest,
  stageInputManifest,
} from '#/processing/session-input.ts'
import { manualInputFixture } from '#test/support/processing-input.ts'
import { foreignFieldRefusal, stageOutputRefusal, suggestedTagsRefusal } from './stage-outputs.ts'

describe('stage output refusal', () => {
  const SYNTHETIC = {
    id: 'synthetic-session/1',
    web: { public_pages: false, prefer_datasheets: false },
  } as const
  const capture = manualInputFixture()
  const lotId = capture.lots[0].id
  const note = { kind: 'note' as const, note_id: capture.notes[0].id, text_sha256: 'a'.repeat(64) }

  function media(subjectIds: readonly string[]) {
    const manifest = canonicalMedia({
      version: 'media-inputs/3',
      context: { groups: [], evidenceNotes: [] },
      batchId: capture.id,
      subjectIds,
      evidence: [],
      attachments: [],
      versions: [],
    })
    return { manifest, sha256: sha256(Buffer.from(manifest)).toString('hex') }
  }

  /** A brief with no entries, sealed as the attempt writer seals one. */
  function emptyBrief(stage: 'examine' | 'research', subjectId: string | null) {
    const brief: SessionBriefDto = {
      schema_version: 'bench-intake-brief/1',
      stage,
      lot_id: subjectId,
      revision: capture.revision,
      sections: [{ name: 'batch', count: 0 }],
      entries: [],
    }
    const pages = briefPages(brief)
    return sealBrief(brief, pages, pages.length)
  }

  /** The Examine lead's input, which seals no Match state. */
  function leadInput(): ProcessingInputV7Dto {
    const base = sessionLeadInputManifest(capture, media([]), SYNTHETIC)
    return stageInputManifest(base, '9'.repeat(64), emptyBrief('examine', null), undefined)
  }

  /** A lot's Research input, sealed in full mode as a lot with no Match outcome is. */
  function researchInput(): ProcessingInputV7Dto {
    const scoped = media(processingSubjectScope(capture, lotId))
    const base = sessionLotInputManifest(capture, lotId, 'research', scoped, SYNTHETIC)
    const match = sealedMatchFor(null, 'research')
    return stageInputManifest(base, '9'.repeat(64), emptyBrief('research', lotId), match)
  }

  function proposal(values: object): StageProposalDto {
    const output = {
      subject_id: lotId,
      summary: 'A 16 MHz crystal.',
      sources: [note],
      relies_on: { fields: ['identity'], sources: [note] },
      ...values,
    }
    validate('StageProposal', output)
    return output as StageProposalDto
  }

  const said = { confidence: 'medium', sources: [{ kind: 'note', note_id: note.note_id }] }
  const examineIdentity = proposal({
    schema_version: 'examine-identity/2',
    markings: [{ observation_id: '3f0c9a52-6d1e-4b7a-8e24-000000000001', text: ['16.000'] }],
    candidates: [{ type: 'Crystal', ...said }],
  })
  const examineFacts = proposal({
    schema_version: 'examine-facts/1',
    relies_on: { fields: ['quantity'], sources: [note] },
    date_code: { value: '2338', ...said },
  })
  const researchIdentity = proposal({
    schema_version: 'research-identity/1',
    resolution: 'resolved',
    mpn: 'HC-49S-16M',
    mpn_evidence: { confidence: 'high', sources: [note] },
    manufacturer: 'Citizen',
    manufacturer_evidence: { confidence: 'medium', sources: [note] },
  })
  const named = proposal({
    schema_version: 'research/1',
    name: { text: '16 MHz crystal', confidence: 'high', sources: [note] },
    datasheet: {
      url: 'https://example.com/hc-49s.pdf',
      pages: [1],
      sources: [note],
    },
  })
  const datasheetOnly = proposal({
    schema_version: 'research/1',
    datasheet: {
      url: 'https://example.com/hc-49s.pdf',
      pages: [1],
      sources: [note],
    },
  })

  function mode(match: SealedMatchDto['mode']): SealedMatchDto {
    const current = { outcome: null, mode: match }
    validate('SealedMatch', current)
    return current
  }

  test('the Examine lead, which works in no Match mode, publishes only its own kinds', () => {
    const lead = leadInput()
    assert.strictEqual('match' in lead, false)

    assert.strictEqual(stageOutputRefusal(lead, examineIdentity), null)
    assert.strictEqual(stageOutputRefusal(lead, examineFacts), null)

    const refused = stageOutputRefusal(lead, named)
    assert.strictEqual(refused?.code, 'validation_failed')
    assert.deepEqual(
      refused?.listIssues()?.map((issue) => issue.path),
      ['/proposal/schema_version', '/proposal/name', '/proposal/datasheet'],
    )
  })

  test("a lot's Research session in its sealed full mode publishes both of its kinds", () => {
    const research = researchInput()
    assert.deepEqual('match' in research && research.match.mode, {
      stage: 'research',
      mode: 'full',
    })

    assert.strictEqual(stageOutputRefusal(research, named), null)
    assert.strictEqual(stageOutputRefusal(research, researchIdentity), null)
    assert.strictEqual(stageOutputRefusal(research, examineIdentity)?.code, 'validation_failed')
  })

  test('the mode the session works in now replaces the sealed one', () => {
    const research = researchInput()

    const gaps = mode({ stage: 'research', mode: 'gaps', fields: ['datasheet'] })
    const outside = stageOutputRefusal(research, named, gaps)
    assert.strictEqual(outside?.code, 'validation_failed')
    assert.deepEqual(
      outside?.listIssues()?.map((issue) => issue.path),
      ['/proposal/name'],
    )
    assert.strictEqual(stageOutputRefusal(research, datasheetOnly, gaps), null)

    const identify = mode({ stage: 'research', mode: 'identify' })
    assert.strictEqual(
      stageOutputRefusal(research, datasheetOnly, identify)?.code,
      'validation_failed',
    )
    assert.strictEqual(stageOutputRefusal(research, researchIdentity, identify), null)
  })

  test('tags are refused unless Auto is on and was when the input was sealed, and one given twice', () => {
    const plain = researchInput()
    const [requested] = automationIntentNotes({
      ...capture,
      settings_intent: {
        value: { shared_tags: { manual: [], auto: true } },
        actor_id: capture.notes[0].actor_id,
        created_at: '2026-12-01T00:00:00.000Z',
      },
    } as unknown as Parameters<typeof automationIntentNotes>[0])
    const asked = { ...plain, notes: [...plain.notes, requested!] }
    const tagged = (...names: string[]) =>
      proposal({
        schema_version: 'research/1',
        tags: names.map((name) => ({ name, confidence: 'medium', sources: [note] })),
      })
    const issues = (refusal: ReturnType<typeof suggestedTagsRefusal>) =>
      refusal?.listIssues()?.map((issue) => issue.path)

    assert.isNull(suggestedTagsRefusal(asked, tagged('SMD', 'Timing'), true))
    assert.deepEqual(issues(suggestedTagsRefusal(asked, tagged('SMD'), false)), ['/proposal/tags'])
    assert.deepEqual(issues(suggestedTagsRefusal(plain, tagged('SMD'), true)), ['/proposal/tags'])
    assert.deepEqual(issues(suggestedTagsRefusal(asked, tagged('SMD', 'Reel', 'smd'), true)), [
      '/proposal/tags/2/name',
    ])
    for (const output of [named, researchIdentity]) {
      assert.isNull(suggestedTagsRefusal(plain, output, false))
    }
    // Match's gaps never include tags: an existing Part's are left as they are.
    const gaps = mode({ stage: 'research', mode: 'gaps', fields: ['datasheet'] })
    const refused = stageOutputRefusal(asked, tagged('SMD'), gaps)
    assert.strictEqual(refused?.code, 'validation_failed')
  })

  test("another Examine kind's field is named by its path before the schema check", () => {
    const quantity = { value: '5', basis: 'label', ...said }
    const identityWithCount = { ...examineIdentity, quantity }
    const refused = foreignFieldRefusal(identityWithCount)
    assert.strictEqual(refused?.code, 'validation_failed')
    assert.deepEqual(
      refused?.listIssues()?.map((issue) => issue.path),
      ['/proposal/quantity'],
    )
    const factsWithMarkings = { ...examineFacts, markings: [], maker: { name: 'Citizen' } }
    assert.deepEqual(
      foreignFieldRefusal(factsWithMarkings)
        ?.listIssues()
        ?.map((issue) => issue.path),
      ['/proposal/markings', '/proposal/maker'],
    )
    // Its own fields, an unknown kind and a field no kind carries are left to the schema.
    assert.strictEqual(foreignFieldRefusal(examineFacts), null)
    assert.strictEqual(
      foreignFieldRefusal({ schema_version: 'examine-identity/1', quantity }),
      null,
    )
    assert.strictEqual(foreignFieldRefusal({ ...examineIdentity, colour: 'red' }), null)
    assert.strictEqual(foreignFieldRefusal(null), null)
  })
})
