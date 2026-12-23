import {
  validate,
  type ResearchIdentityV1Dto,
  type ResearchV1Dto,
  type RetainedSessionProposalDto,
} from '@invimport/contracts'
import { examineFacts, examineIdentity, testId } from '@invimport/contracts/testing'
import { sha256Hex } from '@invimport/test-kit'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  catalogueSources,
  deliveredSourceCheck,
  examineReferences,
  proposalCitations,
  referenceRelied,
  valueSourceEntries,
} from '#/processing/provenance.ts'
import { mediaInputs, MEDIA_BATCH, originalVersion } from '#test/support/media-inputs.ts'

/** The `n`th page a proposal cites, so each citation can be told apart. */
const page = (n: number) => ({ kind: 'web_page' as const, url: `https://example.com/${n}` })
const sources = (n: number) => [page(n)]
const confidence = 'high' as const

/** Every source in a proposal but its reliance, found by walking it. */
function written(value: unknown, key = ''): unknown[] {
  if (Array.isArray(value)) {
    return key === 'sources' ? value : value.flatMap((item) => written(item))
  }
  if (!value || typeof value !== 'object' || key === 'relies_on') {
    return []
  }
  return Object.entries(value).flatMap(([name, item]) => written(item, name))
}

describe('provenance', () => {
  test("an alternative parameter value's sources are checked like the value it was set against", () => {
    const used = { kind: 'note', note_id: randomUUID(), sha256: 'a'.repeat(64) }
    const other = { kind: 'note', note_id: randomUUID(), sha256: 'b'.repeat(64) }
    const proposal = {
      catalogue: {
        category: null,
        parameters: [
          {
            name: 'Voltage',
            value: '25 V',
            sources: [used],
            alternatives: [{ value: '35 V', sources: [other] }],
          },
        ],
      },
    } as unknown as Parameters<typeof catalogueSources>[0]
    expect(catalogueSources(proposal)).toEqual([used, other])
  })

  test('an Examine output resolves its values’ sources to the entries it relies on, each once', () => {
    const label = randomUUID()
    const unused = randomUUID()
    const note = randomUUID()
    const reading = (id: string) => ({
      kind: 'evidence_observation' as const,
      evidence_observation_id: id,
    })
    const facts = {
      schema_version: 'examine-facts/1' as const,
      subject_id: randomUUID(),
      summary: 'Ten in the tube.',
      sources: [],
      relies_on: {
        fields: ['quantity' as const],
        sources: [
          { ...reading(unused), revision: '1' },
          { ...reading(label), revision: '2' },
          { kind: 'note' as const, note_id: note, text_sha256: 'a'.repeat(64) },
        ],
      },
      quantity: {
        value: '10',
        basis: 'Printed on the tube.',
        confidence: 'high' as const,
        sources: [reading(label), { kind: 'note' as const, note_id: note }],
      },
      date_code: {
        value: '2318',
        confidence: 'medium' as const,
        sources: [reading(label)],
      },
    }
    assert.deepEqual(valueSourceEntries(facts as never), [
      { ...reading(label), revision: '2' },
      { kind: 'note', note_id: note, text_sha256: 'a'.repeat(64) },
    ])
    // Research and Images name their sources directly.
    assert.deepEqual(valueSourceEntries({ ...facts, schema_version: 'images/1' } as never), [])
  })

  test('every source a Research output cites is checked, wherever it is written', () => {
    const { sources: read } = examineIdentity()
    const base = {
      subject_id: testId('a', 1),
      summary: 'Found.',
      sources: sources(1),
      relies_on: { fields: ['identity' as const], sources: read as never },
    }
    const said = { kind: 'note' as const, note_id: testId('b', 1), text_sha256: 'a'.repeat(64) }
    const note = { kind: 'alias' as const, text: 'Same', sources: [said] }
    const identity: ResearchIdentityV1Dto = {
      ...base,
      schema_version: 'research-identity/1',
      resolution: 'resolved',
      mpn: 'LM358',
      mpn_evidence: { confidence, sources: sources(3) },
      manufacturer: 'Texas Instruments',
      manufacturer_evidence: { confidence, sources: sources(4) },
      aliases: [{ value: 'A', kind: 'ipn', confidence, sources: sources(5) }],
      cross_references: [{ mpn: 'B', relation: 'equivalent', confidence, sources: sources(6) }],
      match_notes: [note],
    }
    const value = (n: number) => ({
      text: 'Value',
      sources: sources(n),
      confidence,
      alternatives: [{ value: 'Other', sources: sources(n + 1), confidence }],
    })
    const research = {
      ...base,
      schema_version: 'research/1',
      category: {
        choice: 'proposed_new',
        name: 'ICs',
        reason: 'None fits.',
        sources: sources(10),
        confidence,
      },
      name: value(11),
      type: value(13),
      description: value(15),
      manufacturer: {
        mpn: 'LM358',
        company: {
          choice: 'proposed_new',
          name: 'TI',
          reason: 'Not listed.',
          sources: sources(17),
          confidence,
        },
        sources: sources(18),
        confidence,
        alternatives: [{ value: 'Other', sources: sources(19), confidence }],
      },
      parameters: [
        {
          name: 'Voltage',
          value: '5 V',
          template: null,
          category_mapping: null,
          sources: sources(20),
          confidence,
          alternatives: [{ value: '3 V', sources: sources(21), confidence }],
        },
      ],
      datasheet: { version: read[0], sources: sources(22) },
      conflicts: [{ field: 'name', values: ['a', 'b'], sources: sources(23) }],
      match_notes: [note],
    } as unknown as ResearchV1Dto
    validate('ResearchIdentityV1', identity)
    validate('ResearchV1', research)

    expect(new Set(proposalCitations(identity))).toEqual(new Set(written(identity)))
    // The datasheet's own file is cited by naming it, not in a list of sources.
    expect(new Set(proposalCitations(research))).toEqual(
      new Set([...written(research), research.datasheet!.version]),
    )
  })

  test("a session proposal's catalogue is cited as its own sources are", () => {
    const own = { kind: 'note', note_id: testId('b', 1), text_sha256: 'a'.repeat(64) }
    const proposal = {
      schema_version: 'bench-intake-proposal/6',
      sources: [own],
      catalogue: {
        category: { sources: sources(1) },
        parameters: [],
        manufacturer: { sources: sources(2), company: { sources: sources(3) } },
        supplier: { sources: sources(4), company: { sources: sources(5) } },
        description: { sources: sources(6) },
      },
    } as unknown as RetainedSessionProposalDto

    expect(proposalCitations(proposal)).toEqual([own, ...[1, 2, 3, 4, 5, 6].map(page)])
  })

  test("an Examine output's own sources are cited; its values name them by reference", () => {
    const facts = examineFacts()
    const identity = examineIdentity()

    assert.deepEqual(proposalCitations(facts), facts.sources)
    assert.deepEqual(proposalCitations(identity), identity.sources)
    assert.deepEqual(
      [...examineReferences(facts), ...examineReferences(identity)].map(({ path }) => path),
      ['/proposal/quantity/sources/0', '/proposal/candidates/0/sources/0'],
    )
  })

  test('a reference is relied on only as its own kind and ID', () => {
    const { relies_on } = examineIdentity()
    const [photo] = relies_on.sources
    assert(photo?.kind === 'media_version')

    assert.isTrue(
      referenceRelied({ kind: 'media_version', version_id: photo.version_id }, relies_on.sources),
    )
    for (const reference of [
      { kind: 'media_version', version_id: testId('f', 1) },
      { kind: 'note', note_id: photo.version_id },
      { kind: 'inbox_item', inbox_item_id: photo.version_id },
      { kind: 'evidence_observation', evidence_observation_id: photo.version_id },
    ] as const) {
      assert.isFalse(referenceRelied(reference, relies_on.sources), reference.kind)
    }
  })

  test('a note or file may be cited only as this input delivered it', () => {
    const photo = originalVersion(1)
    const later = originalVersion(2)
    const media = mediaInputs(testId('a', 1), [photo])
    const text = 'Ten in the bag.'
    const note = {
      id: testId('b', 1),
      subject_id: null,
      text,
      actor_id: testId('c', 1),
      created_at: '2026-01-01T00:00:00.000Z',
      producer: 'human' as const,
    }
    const delivered = {
      batchId: MEDIA_BATCH,
      notes: [note],
      media: { manifest: media.bytes.toString('utf8'), sha256: media.digest.toString('hex') },
    }
    const check = deliveredSourceCheck(delivered)
    const cited = (version: typeof photo) => ({
      kind: 'media_version' as const,
      version_id: version.versionId,
      evidence_id: version.evidenceId,
      sha256: version.digest,
    })
    const citedNote = { kind: 'note' as const, note_id: note.id, text_sha256: sha256Hex(text) }

    assert.isTrue(check(citedNote))
    assert.isFalse(check({ ...citedNote, text_sha256: sha256Hex('Twelve in the bag.') }))
    assert.isFalse(check({ ...citedNote, note_id: testId('b', 2) }))
    assert.isTrue(check(cited(photo)))
    assert.isFalse(check({ ...cited(photo), sha256: later.digest }))
    assert.isFalse(check({ ...cited(photo), evidence_id: later.evidenceId }))
    // A file sent after the session started counts once it is named as sent.
    assert.isFalse(check(cited(later)))
    assert.isTrue(deliveredSourceCheck(delivered, [later])(cited(later)))
  })
})
