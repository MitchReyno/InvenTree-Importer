import { assert, describe, expect, test } from 'vitest'
import { BRIEF_MAX_PAGES, type BriefEntryDto, type SessionBriefDto } from '@invimport/contracts'
import {
  BRIEF_ENTRY_MAX_BYTES,
  briefDigest,
  briefPages,
  briefViewKeepable,
  openingBrief,
  pageToken,
  readPageToken,
  sealBrief,
} from '#/processing/brief/brief-pages.service.ts'

describe('brief-pages.service', () => {
  const instruction = (index: number, text: string): BriefEntryDto => ({
    kind: 'instruction',
    instruction_id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    group_id: null,
    text,
  })

  const sampleBrief = (entries: BriefEntryDto[]): SessionBriefDto => ({
    schema_version: 'bench-intake-brief/1',
    stage: 'research',
    lot_id: '00000000-0000-4000-8000-000000000001',
    revision: '1',
    sections: [{ name: 'batch', count: entries.length }],
    entries,
  })

  test('packs empty, normal and oversized entries into bounded pages and rejects over-capacity briefs', () => {
    const empty = briefPages(sampleBrief([]))
    assert.strictEqual(empty.length, 1)
    assert.strictEqual(empty[0].page.index, 1)
    assert.deepEqual(empty[0].page.entries, [])

    // A contract-valid evidence entry with many regions exceeds BRIEF_PAGE_MAX_BYTES and gets its own page.
    const bigEntry: BriefEntryDto = {
      kind: 'evidence',
      evidence_id: '00000000-0000-4000-8000-000000000040',
      version_id: '00000000-0000-4000-8000-000000000041',
      sha256: 'a'.repeat(64),
      media_type: 'image/jpeg',
      label: 'Dense sheet',
      regions: Array.from({ length: 200 }, (_, i) => ({
        observation_id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
        page: 1,
        region: {
          kind: 'pixels',
          x: i,
          y: 0,
          width: 10,
          height: 10,
          source_width: 4000,
          source_height: 3000,
        },
        lot_id: '00000000-0000-4000-8000-000000000001',
      })),
    }
    const smallEntry = instruction(2, 'small')
    const packed = briefPages(sampleBrief([smallEntry, bigEntry, instruction(3, 'after')]))
    assert.strictEqual(packed.length, 3)
    assert.deepEqual(
      packed.map((p) => p.page.index),
      [1, 2, 3],
    )
    assert.strictEqual(packed[1].page.entries.length, 1)

    // Deliberately oversized entry (> BRIEF_ENTRY_MAX_BYTES) is rejected as over capacity.
    const tooLarge = instruction(4, 'x'.repeat(BRIEF_ENTRY_MAX_BYTES + 100))
    expect(() => briefPages(sampleBrief([tooLarge]))).toThrow(/processing_input_capacity/)

    // Each contract-valid 6,000-char multibyte instruction (~18 KB) cannot share a 32 KiB page
    // with another, so BRIEF_MAX_PAGES + 1 entries exceed the page limit.
    const many = Array.from({ length: BRIEF_MAX_PAGES + 1 }, (_, i) =>
      instruction(i + 1, '€'.repeat(6_000)),
    )
    expect(() => briefPages(sampleBrief(many))).toThrow(/processing_input_capacity/)
  })

  test('openingBrief fits leading inline entries within budget and reports where the remainder starts', () => {
    // 4,000 three-byte UTF-8 code points stay under the 8,192-character instruction limit while
    // producing ~12 KB entries so six entries span multiple 32 KiB pages.
    const entries = Array.from({ length: 6 }, (_, i) => instruction(i + 1, '€'.repeat(4_000)))
    const brief = sampleBrief(entries)
    const pages = briefPages(brief)
    assert.ok(pages.length >= 3)

    // Inline first 2 pages, leave the rest stored.
    const sealed = sealBrief(brief, pages, 2)
    assert.strictEqual(sealed.sha256, briefDigest(brief))
    assert.strictEqual(briefViewKeepable(brief), true)

    // Generous budget fits all inline entries and points rest to page 3 (first stored page).
    const allInline = openingBrief(
      sealed,
      (page, shown, total) => ({ page, shown, total }),
      1024 * 1024,
    )
    const inlineCount =
      (sealed.pages[0].entries?.length ?? 0) + (sealed.pages[1].entries?.length ?? 0)
    assert.strictEqual(allInline.entries.length, inlineCount)
    assert.deepEqual(allInline.rest, { page: 3, shown: inlineCount, total: entries.length })

    // Tight budget truncates inside inline entries, returns the exact leading prefix, and points
    // rest to the next unshown entry's page; one more entry would exceed the budget.
    const tightBudget = 15_000
    const tight = openingBrief(
      sealed,
      (page, shown, total) => ({ page, shown, total }),
      tightBudget,
    )
    assert.deepEqual(tight.entries, [entries[0]])
    assert.deepEqual(tight.rest, { page: 1, shown: 1, total: entries.length })
    assert.ok(Buffer.byteLength(JSON.stringify(tight), 'utf8') <= tightBudget)
    const withOneMore = {
      ...tight,
      entries: [entries[0], entries[1]],
      rest: { page: 2, shown: 2, total: entries.length },
    }
    assert.ok(Buffer.byteLength(JSON.stringify(withOneMore), 'utf8') > tightBudget)

    // When every page is inline and fits, rest is null.
    const full = sealBrief(brief, pages, pages.length)
    const fitsAll = openingBrief(
      full,
      (page, shown, total) => ({ page, shown, total }),
      1024 * 1024,
    )
    assert.strictEqual(fitsAll.entries.length, entries.length)
    assert.strictEqual(fitsAll.rest, null)
  })

  test('pageToken and readPageToken round-trip valid cursors and refuse malformed tokens', () => {
    const cursor = {
      attemptId: '00000000-0000-4000-8000-000000000001',
      view: 'sealed' as const,
      digest: 'a'.repeat(64),
      page: 2,
    }
    assert.deepEqual(readPageToken(pageToken(cursor)), cursor)
    assert.strictEqual(readPageToken('not-json'), null)
    assert.strictEqual(
      readPageToken(
        Buffer.from(JSON.stringify({ ...cursor, page: 0 }), 'utf8').toString('base64url'),
      ),
      null,
    )
    assert.strictEqual(
      readPageToken(
        Buffer.from(JSON.stringify({ ...cursor, digest: 'short' }), 'utf8').toString('base64url'),
      ),
      null,
    )
    assert.strictEqual(
      readPageToken(
        Buffer.from(JSON.stringify({ ...cursor, extra: true }), 'utf8').toString('base64url'),
      ),
      null,
    )
  })
})
