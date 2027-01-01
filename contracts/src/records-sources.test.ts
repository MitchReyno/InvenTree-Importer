import { describe, expect, test } from 'vitest'
import type { MediaSnapshotDto } from './media.ts'
import type { ProcessingRelianceDto } from './processing.ts'
import {
  citedEntry,
  mediaKindsOf,
  recordSources,
  referencedEntries,
  said,
  type OtherValue,
} from './records-sources.ts'

const id = (n: number) => `3c8f2d51-6e3b-4f9c-8d22-${n.toString(16).padStart(12, '0')}`

const snapshot = {
  evidence: [
    { id: id(1), versions: [{ id: id(2), media_type: 'image/jpeg' }] },
    { id: id(3), versions: [{ id: id(4), media_type: 'application/pdf' }] },
  ],
  removed: [
    { id: id(11), removed_versions: [{ id: id(12), kind: 'original', media_type: 'image/png' }] },
    {
      id: id(13),
      removed_versions: [{ id: id(14), kind: 'original', media_type: 'application/pdf' }],
    },
  ],
} as unknown as MediaSnapshotDto
const media = mediaKindsOf(snapshot)

const reliance: ProcessingRelianceDto = {
  fields: ['quantity'],
  sources: [
    { kind: 'media_version', evidence_id: id(1), version_id: id(2), sha256: 'a'.repeat(64) },
    { kind: 'note', note_id: id(5), text_sha256: 'b'.repeat(64) },
    { kind: 'evidence_observation', evidence_observation_id: id(6), revision: '3' },
    { kind: 'inbox_item', inbox_item_id: id(7) },
    { kind: 'observation_set', lot_id: id(8), version: '2' },
  ],
}

describe('mediaKindsOf', () => {
  test('an image version is a photo and anything else a document', () => {
    expect(Object.fromEntries(mediaKindsOf({ evidence: snapshot.evidence }))).toEqual({
      [id(2)]: 'photo',
      [id(4)]: 'document',
    })
  })

  test('a removed photo is still a photo', () => {
    expect(
      citedEntry(
        { kind: 'media_version', evidence_id: id(11), version_id: id(12), sha256: 'c'.repeat(64) },
        media,
      ),
    ).toEqual({ kind: 'photo', evidence_id: id(11), version_id: id(12) })
  })
})

describe('citedEntry', () => {
  test('a version the read cannot see counts as a document', () => {
    expect(
      citedEntry(
        { kind: 'media_version', evidence_id: id(9), version_id: id(10), sha256: 'c'.repeat(64) },
        media,
      ),
    ).toEqual({ kind: 'document', evidence_id: id(9), version_id: id(10) })
  })

  test('a web page keeps its title only when it has one', () => {
    expect(citedEntry({ kind: 'web_page', url: 'https://example.com/a' }, media)).toEqual({
      kind: 'web_page',
      url: 'https://example.com/a',
    })
  })
})

describe('referencedEntries', () => {
  test('each reference resolves to the reliance entry it names', () => {
    expect(
      referencedEntries(
        [
          { kind: 'media_version', version_id: id(2) },
          { kind: 'note', note_id: id(5) },
          { kind: 'evidence_observation', evidence_observation_id: id(6) },
          { kind: 'inbox_item', inbox_item_id: id(7) },
        ],
        reliance,
        media,
      ),
    ).toEqual([
      { kind: 'photo', evidence_id: id(1), version_id: id(2) },
      { kind: 'note', note_id: id(5) },
      { kind: 'observation', evidence_observation_id: id(6), revision: '3' },
      { kind: 'answer', inbox_item_id: id(7) },
    ])
  })

  test('a reference the reliance does not hold resolves to nothing', () => {
    expect(
      referencedEntries(
        [
          { kind: 'media_version', version_id: id(4) },
          { kind: 'note', note_id: id(6) },
          { kind: 'evidence_observation', evidence_observation_id: id(5) },
          { kind: 'inbox_item', inbox_item_id: id(8) },
        ],
        reliance,
        media,
      ),
    ).toEqual([])
    expect(referencedEntries(undefined, reliance, media)).toEqual([])
  })
})

const other = (value: string, step: 'examine' | 'research', alternative: boolean): OtherValue => ({
  value,
  text: value,
  from: { step, proposal_id: id(20), alternative, sources: [] },
})

describe('recordSources', () => {
  test('a field joining several values keeps at most the sources a record holds', () => {
    const notes = Array.from({ length: 40 }, (_, index) => ({
      kind: 'note' as const,
      note_id: id(100 + index),
    }))
    const summary = recordSources({
      value: 'NOS, nsn:5961-00-123-4567',
      compare: 'exact',
      entries: notes,
    })
    expect(summary.count).toBe(32)
    expect(summary.entries).toEqual(notes.slice(0, 32))
  })

  test('a source cited twice counts once', () => {
    const page = 'https://example.com/lm337.pdf'
    const summary = recordSources({
      value: 'LM337T',
      compare: 'part_number',
      entries: [
        citedEntry({ kind: 'web_page', url: page, title: 'Datasheet' }, media),
        citedEntry({ kind: 'web_page', url: page, read_at: '2026-12-01T00:00:00.000Z' }, media),
        citedEntry({ kind: 'note', note_id: id(5), text_sha256: 'b'.repeat(64) }, media),
        citedEntry({ kind: 'note', note_id: id(5), text_sha256: 'b'.repeat(64) }, media),
      ],
    })
    expect(summary.count).toBe(2)
    expect(summary.entries).toEqual([
      { kind: 'web_page', url: page, title: 'Datasheet' },
      { kind: 'note', note_id: id(5) },
    ])
  })

  test('each different value is listed once with everyone who gave it', () => {
    const summary = recordSources({
      value: 'LM337T',
      compare: 'part_number',
      entries: [{ kind: 'note', note_id: id(5) }],
      alternatives: [other('LM317T', 'research', true)],
      earlier: [other('lm 317t', 'examine', false), other('LM337', 'examine', false)],
    })
    expect(summary).toEqual({
      count: 1,
      kinds: [{ kind: 'note', count: 1 }],
      entries: [{ kind: 'note', note_id: id(5) }],
      conflict: true,
      conflicting: 2,
      others: [
        {
          value: 'lm 317t',
          from: [other('lm 317t', 'examine', false).from, other('LM317T', 'research', true).from],
        },
      ],
    })
  })

  test('a long other value is clipped to 256 characters', () => {
    const long = 'x'.repeat(300)
    const summary = recordSources({
      value: 'y',
      compare: 'exact',
      entries: [],
      alternatives: [other(long, 'examine', true)],
    })
    expect([...summary.others[0].value]).toHaveLength(256)
    expect(summary.others[0].value.endsWith('…')).toBe(true)
  })
})

describe('said', () => {
  test('a value with no level carries only its sources', () => {
    const sources = recordSources({ value: 'x', compare: 'exact', entries: [] })
    expect(said(undefined, sources)).toEqual({ sources })
    expect(said('low', sources)).toEqual({ confidence: 'low', sources })
  })

  test('a value keeps the reason its agent gave', () => {
    const sources = recordSources({ value: 'x', compare: 'exact', entries: [] })
    expect(said('low', sources, 'Part of the code is torn off.')).toEqual({
      confidence: 'low',
      sources,
      stated_reason: 'Part of the code is torn off.',
    })
  })
})
