import {
  Id,
  StageProposal,
  validate,
  type ResearchIdentityV1Dto,
  type ResearchV1Dto,
} from '@invimport/contracts'
import { examineFacts, examineIdentity, testId } from '@invimport/contracts/testing'
import { sha256Hex } from '@invimport/test-kit'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  deliveredSourceCheck,
  examineReferences,
  proposalCitations,
  proposalLinks,
  referenceRelied,
  valueSourceEntries,
} from '#/processing/provenance.ts'
import { mediaInputs, MEDIA_BATCH, originalVersion } from '#test/support/media-inputs.ts'
import { proposalsNamingSources } from '#test/support/named-sources.ts'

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

/** Ids that name no source: the output's own lot, a file's owner and InvenTree's context. */
const OTHER_IDS = ['subject_id', 'evidence_id', 'target_context_id']

/** The fields under a schema that hold an id a source could have, found by the id's format. */
function idFields(schema: Record<string, any>): string[] {
  const inside = [...(schema.anyOf ?? []), ...(schema.items ? [schema.items] : [])]
  const isId = (field: Record<string, any>): boolean =>
    field.pattern === Id.pattern ||
    [...(field.anyOf ?? []), ...(field.items ? [field.items] : [])].some(isId)
  return [
    ...inside.flatMap((option: object) => idFields(option)),
    ...Object.entries<Record<string, any>>(schema.properties ?? {}).flatMap(([name, field]) => [
      ...(isId(field) && !OTHER_IDS.includes(name) ? [name] : []),
      ...idFields(field),
    ]),
  ]
}

const ROW_IDS = [...new Set(idFields(StageProposal))]

/** Every place an output's contract can name such a row, as `candidates[].sources[].note_id`. */
function placesInContract(schema: Record<string, any>, at = ''): string[] {
  if (schema.anyOf?.some((option: object) => 'type' in option || 'anyOf' in option)) {
    return schema.anyOf.flatMap((option: object) => placesInContract(option, at))
  }
  if (schema.items) {
    return placesInContract(schema.items, `${at}[]`)
  }
  return Object.entries<Record<string, any>>(schema.properties ?? {}).flatMap(([name, value]) => [
    ...(ROW_IDS.includes(name) ? [`${at}.${name}`] : []),
    ...placesInContract(value, at ? `${at}.${name}` : name),
  ])
}

/** Each place an output names a row, with the row's id. */
function placesIn(value: unknown, at = ''): { place: string; id: string }[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => placesIn(item, `${at}[]`))
  }
  if (!value || typeof value !== 'object') {
    return []
  }
  return Object.entries(value).flatMap(([name, item]) => [
    ...(ROW_IDS.includes(name) ? [{ place: `${at}.${name}`, id: item as string }] : []),
    ...placesIn(item, at ? `${at}.${name}` : name),
  ])
}

/**
 * Places that name a row but link nothing: a value is relied on by its reference, a picture shows
 * a file its output cites when it rests on it, and a catalogue choice names an InvenTree record.
 */
const unlinked = (place: string) =>
  place.startsWith('relies_on.values[]') ||
  place.startsWith('images[].recipe') ||
  place.includes('figures[].source.') ||
  /\.(reference|template|category_mapping)\./.test(place)

/** Whether an Examine value's sources are at this place: references to what the output relies on. */
const refers = (version: string, place: string) =>
  version.startsWith('examine-') && !/^(sources|match_notes|markings|relies_on)\b/.test(place)

describe('provenance', () => {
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
      tags: [{ name: 'SMD', sources: sources(24), confidence }],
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

  describe('proposalLinks', () => {
    const outputs = proposalsNamingSources()

    test('links every place an output of each kind can name a source, by how it names it', () => {
      assert.strictEqual(outputs.length, StageProposal.anyOf.length)
      for (const output of outputs) {
        const version = output.schema_version
        const expected = placesIn(output)
          .filter(({ place }) => !unlinked(place) && !refers(version, place))
          .map(({ place, id }) => {
            const relation = place.startsWith('relies_on.')
              ? 'relied'
              : place.startsWith('markings[]')
                ? 'marked'
                : 'cited'
            return `${relation} ${id}`
          })
        const links = proposalLinks(output).map((link) => `${link.relation} ${link.sourceId}`)
        assert.deepEqual([...links].sort(), [...expected].sort(), version)
      }
    })

    test('the outputs above fill every place their contracts have, so a new one is not missed', () => {
      for (const schema of StageProposal.anyOf) {
        const version = schema.properties.schema_version.const
        const filled = placesIn(outputs.find((output) => output.schema_version === version))
        const contract = placesInContract(schema).filter((place) => !unlinked(place))
        assert.deepEqual(
          contract.filter((place) => !filled.some((one) => one.place === place)),
          [],
          version,
        )
      }
    })

    test('an Examine value refers only to what its output relies on', () => {
      for (const output of outputs) {
        const links = proposalLinks(output)
        for (const { place, id } of placesIn(output)) {
          if (refers(output.schema_version, place) && !unlinked(place)) {
            assert.isTrue(
              links.some((link) => link.relation === 'relied' && link.sourceId === id),
              `${output.schema_version} ${place}`,
            )
          }
        }
      }
    })

    test('keeps each kind, and the version of an observation set alone', () => {
      const relied = proposalLinks(outputs[0]).filter((link) => link.relation === 'relied')
      assert.deepEqual(
        new Set(relied.map((link) => link.kind)),
        new Set([
          'note',
          'media_version',
          'evidence_observation',
          'observation_set',
          'inbox_item',
          'proposal',
        ]),
      )
      for (const link of relied) {
        // Above JavaScript's safe integers, so it can't have passed through a number.
        const version = link.kind === 'observation_set' ? 9007199254740993n : undefined
        assert.strictEqual(link.version, version, link.kind)
      }
    })

    test('a source named twice links once for each way it is named', () => {
      const seen = { kind: 'note' as const, note_id: testId('c', 1), text_sha256: 'a'.repeat(64) }
      const observation = testId('c', 2)
      const base = examineIdentity()
      const output = examineIdentity({
        sources: [seen],
        match_notes: [{ kind: 'alias', text: 'Same', sources: [seen] }],
        markings: [
          { observation_id: observation, text: ['A'] },
          { observation_id: observation, text: ['B'] },
        ],
        relies_on: {
          ...base.relies_on,
          sources: [
            ...base.relies_on.sources,
            seen,
            { kind: 'evidence_observation', evidence_observation_id: observation, revision: '1' },
          ],
        },
      })
      const named = proposalLinks(output)
        .filter((link) => [seen.note_id, observation].includes(link.sourceId))
        .map((link) => `${link.relation} ${link.kind}`)
      assert.deepEqual(named.sort(), [
        'cited note',
        'marked evidence_observation',
        'relied evidence_observation',
        'relied note',
      ])
    })
  })
})
