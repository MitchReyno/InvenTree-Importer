import type { PoolClient } from 'pg'
import {
  BRIEF_MAX_PAGES,
  validate,
  type BriefEntryDto,
  type SessionBriefDto,
} from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { sha256Hex } from '@invimport/test-kit'
import {
  BRIEF_ENTRY_MAX_BYTES,
  BRIEF_PAGE_MAX_BYTES,
  BRIEF_VIEWS_PER_ATTEMPT,
  briefDigest,
  briefPages,
  briefViewKeepable,
  keepCurrentView,
  keptCurrentView,
  openingBrief,
  pageToken,
  readPageToken,
  sealBrief,
  sealedBriefPage,
  storeInputPages,
} from './brief-pages.service.ts'

const INPUT = testId('a', 1)
const ATTEMPT = testId('a', 2)

/** A note of `length` characters. */
function note(index: number, length: number, letter = 'x'): BriefEntryDto {
  const text = letter.repeat(length)
  return {
    kind: 'note',
    source: 'human',
    note_id: testId('b', index),
    subject_id: null,
    evidence_id: null,
    group_id: null,
    text,
    text_sha256: sha256Hex(text),
    actor_id: testId('c', 1),
    created_at: '2026-01-01T00:00:00.000Z',
  }
}

/** A note of control characters, each six bytes once escaped, so it is past a usual page. */
const wideNote = (index: number) => note(index, 8192, '\u0001')

function brief(...entries: BriefEntryDto[]): SessionBriefDto {
  const value: SessionBriefDto = {
    schema_version: 'bench-intake-brief/1',
    stage: 'research',
    lot_id: testId('d', 1),
    revision: '4',
    sections: [{ name: 'human', count: entries.length }],
    entries,
  }
  validate('SessionBrief', value)
  return value
}

/** The page and view stores: pages by input and index, views by attempt and digest. */
function store() {
  const pages = new Map<string, { page_bytes: Buffer; page_digest: Buffer }>()
  const views = new Map<string, { brief_bytes: Buffer; brief_digest: Buffer }>()
  const viewKey = (attempt: unknown, digest: unknown) =>
    `${attempt}/${(digest as Buffer).toString('hex')}`
  const { pool } = fakePool([
    {
      match: 'INSERT INTO public.processing_input_page',
      reply: ([input, index, bytes, digest]) => {
        pages.set(`${input}/${index}`, {
          page_bytes: bytes as Buffer,
          page_digest: digest as Buffer,
        })
        return []
      },
    },
    {
      match: 'SELECT page_bytes',
      reply: ([input, index]) => {
        const page = pages.get(`${input}/${index}`)
        return page ? [page] : []
      },
    },
    {
      match: 'INSERT INTO public.processing_brief_view',
      reply: ([attempt, digest, bytes]) => {
        views.delete(viewKey(attempt, digest))
        views.set(viewKey(attempt, digest), {
          brief_bytes: bytes as Buffer,
          brief_digest: digest as Buffer,
        })
        return []
      },
    },
    {
      // Keeps the latest `limit` by `read_at`, as `deleteOlderBriefViews` does
      // (`brief-pages.repository.ts`). Each read here comes at its own time, so none tie.
      match: 'DELETE FROM public.processing_brief_view',
      reply: ([attempt, limit]) => {
        const own = [...views.keys()].filter((key) => key.startsWith(`${attempt}/`))
        own.slice(0, -(limit as number)).forEach((key) => views.delete(key))
        return []
      },
    },
    {
      match: 'SELECT brief_bytes',
      reply: ([attempt, digest]) => {
        const view = views.get(viewKey(attempt, digest))
        return view ? [view] : []
      },
    },
  ])
  return { client: pool as unknown as PoolClient, pages }
}

describe('brief-pages.service', () => {
  test('entries fill pages in order, and a large one has a page to itself', () => {
    const entries = [0, 1, 2, 3, 4].map((index) => note(index, 8192))
    const pages = briefPages(brief(...entries))

    assert.deepEqual(
      pages.map(({ page }) => [page.index, page.entries.length]),
      [
        [1, 3],
        [2, 2],
      ],
    )
    assert.deepEqual(
      pages.flatMap(({ page }) => page.entries),
      entries,
    )
    assert.isTrue(pages.every(({ bytes }) => bytes.length <= BRIEF_PAGE_MAX_BYTES + 200))
    assert.deepEqual(
      briefPages(brief(note(0, 10), wideNote(1), note(2, 10))).map(
        ({ page }) => page.entries.length,
      ),
      [1, 1, 1],
    )

    // A contract-valid evidence entry with 200 regions exceeds BRIEF_PAGE_MAX_BYTES and gets its own page.
    const bigEvidence: BriefEntryDto = {
      kind: 'evidence',
      evidence_id: testId('e', 40),
      version_id: testId('e', 41),
      sha256: 'a'.repeat(64),
      media_type: 'image/jpeg',
      label: 'Dense sheet',
      regions: Array.from({ length: 200 }, (_, i) => ({
        observation_id: testId('f', i + 1),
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
        lot_id: testId('d', 1),
      })),
    }
    const packed = briefPages(brief(note(10, 5), bigEvidence, note(11, 5)))
    assert.strictEqual(packed.length, 3)
    assert.deepEqual(
      packed.map(({ page }) => page.index),
      [1, 2, 3],
    )
    assert.strictEqual(packed[1]!.page.entries.length, 1)
  })

  test('a brief with nothing in it still has one page', () => {
    const [only, ...others] = briefPages(brief())

    assert.strictEqual(only!.page.index, 1)
    assert.deepEqual(only!.page.entries, [])
    assert.deepEqual(others, [])
  })

  test('a brief of more pages than allowed is over capacity', () => {
    const wide = (count: number) => brief(...Array.from({ length: count }, (_, i) => wideNote(i)))

    assert.lengthOf(briefPages(wide(BRIEF_MAX_PAGES)), BRIEF_MAX_PAGES)
    assert.throws(() => briefPages(wide(BRIEF_MAX_PAGES + 1)), 'processing_input_capacity')

    // Multibyte UTF-8 characters (3 bytes each) distinguish UTF-8 byte limits from JS char length.
    const multibyte = brief(
      ...Array.from({ length: BRIEF_MAX_PAGES + 1 }, (_, i) => ({
        kind: 'instruction' as const,
        instruction_id: testId('c', i + 1),
        group_id: null,
        text: '€'.repeat(6_000),
      })),
    )
    assert.throws(() => briefPages(multibyte), 'processing_input_capacity')
  })

  test('a single entry past the entry byte limit is over capacity', () => {
    const tooLarge: BriefEntryDto = {
      kind: 'instruction',
      instruction_id: testId('c', 1),
      group_id: null,
      text: 'x'.repeat(BRIEF_ENTRY_MAX_BYTES + 100),
    }
    const oversized: SessionBriefDto = {
      schema_version: 'bench-intake-brief/1',
      stage: 'research',
      lot_id: testId('b', 1),
      revision: '1',
      sections: [{ name: 'batch', count: 1 }],
      entries: [tooLarge],
    }
    assert.throws(() => briefPages(oversized), 'processing_input_capacity')
  })

  test('the first pages are sealed in the manifest, and the rest are read from the store', async () => {
    const whole = brief(note(0, 8192), note(1, 8192), note(2, 8192), note(3, 8192), note(4, 8192))
    const pages = briefPages(whole)
    const sealed = sealBrief(whole, pages, 1)
    validate('SealedBrief', sealed)
    const { client } = store()
    await storeInputPages(client, INPUT, pages.slice(1))

    assert.strictEqual(sealed.sha256, briefDigest(whole))
    assert.deepEqual(
      sealed.pages.map((page) => page.entries !== undefined),
      pages.map((_, index) => index === 0),
    )
    const read = await Promise.all(
      sealed.pages.map((page) => sealedBriefPage(client, INPUT, sealed, page.index)),
    )
    assert.deepEqual(read.flat(), whole.entries)
  })

  test('a page that is missing, or another than was sealed, is refused', async () => {
    const whole = brief(note(0, 10))
    const pages = briefPages(whole)
    const sealed = sealBrief(whole, pages, 0)
    const { client, pages: kept } = store()

    await expect(sealedBriefPage(client, INPUT, sealed, 1)).rejects.toMatchObject({
      code: 'processing_input_page_missing',
    })
    await expect(sealedBriefPage(client, INPUT, sealed, 2)).rejects.toMatchObject({
      code: 'brief_page_not_found',
      statusCode: 404,
    })
    await storeInputPages(client, INPUT, briefPages(brief(note(1, 10))))
    await expect(sealedBriefPage(client, INPUT, sealed, 1)).rejects.toMatchObject({
      code: 'processing_input_page_corrupt',
    })
    kept.set(`${INPUT}/1`, { page_bytes: Buffer.from('{}'), page_digest: pages[0]!.digest })
    await expect(sealedBriefPage(client, INPUT, sealed, 1)).rejects.toThrow(
      'retained_bytes_corrupt',
    )
  })

  test('a kept view is read back by its digest, for its own attempt', async () => {
    const { client } = store()
    const whole = brief(note(0, 10))
    const digest = briefDigest(whole)

    assert.isTrue(briefViewKeepable(whole))
    assert.isTrue(await keepCurrentView(client, ATTEMPT, whole))
    assert.deepEqual(await keptCurrentView(client, ATTEMPT, digest), whole)
    assert.isNull(await keptCurrentView(client, INPUT, digest))
    const large = brief(...Array.from({ length: 300 }, (_, index) => note(index, 8192)))
    assert.isFalse(briefViewKeepable(large))
    assert.isFalse(await keepCurrentView(client, ATTEMPT, large))
    assert.isNull(await keptCurrentView(client, ATTEMPT, briefDigest(large)))
  })

  test('an attempt keeps its latest few views, and reading one again keeps it', async () => {
    const { client } = store()
    const views = Array.from({ length: BRIEF_VIEWS_PER_ATTEMPT + 1 }, (_, index) =>
      brief(note(index, 10)),
    )
    const [first, second] = views
    for (const view of [...views.slice(0, -1), first!, views.at(-1)!]) {
      await keepCurrentView(client, ATTEMPT, view)
    }

    assert.isNotNull(await keptCurrentView(client, ATTEMPT, briefDigest(first!)))
    assert.isNull(await keptCurrentView(client, ATTEMPT, briefDigest(second!)))
  })

  test('a page token reads back as the page it names, and anything else as none', () => {
    const cursor = { attemptId: ATTEMPT, view: 'sealed' as const, digest: 'a'.repeat(64), page: 2 }
    const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

    assert.deepEqual(readPageToken(pageToken(cursor)), cursor)
    for (const token of [
      '',
      'x',
      'not-json',
      encoded(null),
      encoded([]),
      encoded({ ...cursor, view: 'other' }),
      encoded({ ...cursor, digest: 'A'.repeat(64) }),
      encoded({ ...cursor, digest: 'deadbeef' }),
      encoded({ ...cursor, page: 0 }),
      encoded({ ...cursor, page: BRIEF_MAX_PAGES + 1 }),
      encoded({ ...cursor, page: '2' }),
      encoded({ ...cursor, extra: 1 }),
    ]) {
      assert.isNull(readPageToken(token), token)
    }
  })

  test('the opening shows as many leading entries as fit, and says where the rest are', () => {
    const whole = brief(note(0, 100), note(1, 100), note(2, 100))
    const sealed = sealBrief(whole, briefPages(whole), 1)
    const rest = (page: number, shown: number, total: number) => ({ page, shown, total })
    const size = (count: number) =>
      Buffer.byteLength(
        JSON.stringify({ ...openingBrief(sealed, rest), entries: whole.entries.slice(0, count) }),
      )

    assert.deepEqual(openingBrief(sealed, rest).entries, whole.entries)
    assert.isNull(openingBrief(sealed, rest).rest)
    const cut = openingBrief(sealed, rest, size(2) + 40)
    assert.deepEqual(cut.entries, whole.entries.slice(0, 2))
    assert.deepEqual(cut.rest, { page: 1, shown: 2, total: 3 })
    assert.isAtMost(Buffer.byteLength(JSON.stringify(cut)), size(2) + 40)
  })

  test('an opening whose pages are stored names the first stored one', () => {
    const whole = brief(...Array.from({ length: 5 }, (_, index) => note(index, 8192)))
    const pages = briefPages(whole)
    const opening = openingBrief(sealBrief(whole, pages, 1), (page, shown, total) => [
      page,
      shown,
      total,
    ])

    assert.deepEqual(opening.rest, [2, pages[0]!.page.entries.length, 5])

    // Spanning multiple inline pages with multibyte UTF-8 entries (4,000 three-byte chars ≈ 12 KB each)
    // verifies UTF-8 byte budgeting across inline pages, tight-budget truncation, and full-inline sealing.
    const multi = brief(
      ...Array.from({ length: 6 }, (_, index) => ({
        kind: 'instruction' as const,
        instruction_id: testId('c', index + 1),
        group_id: null,
        text: '€'.repeat(4_000),
      })),
    )
    const multiPages = briefPages(multi)
    assert.isAtLeast(multiPages.length, 3)
    const sealedTwo = sealBrief(multi, multiPages, 2)
    assert.strictEqual(sealedTwo.sha256, briefDigest(multi))
    assert.isTrue(briefViewKeepable(multi))
    const inlineEntries = [...multiPages[0]!.page.entries, ...multiPages[1]!.page.entries]
    const acrossTwo = openingBrief(
      sealedTwo,
      (page, shown, total) => ({ page, shown, total }),
      1024 * 1024,
    )
    assert.deepEqual(acrossTwo.entries, inlineEntries)
    assert.deepEqual(acrossTwo.rest, {
      page: 3,
      shown: inlineEntries.length,
      total: multi.entries.length,
    })

    // Tight budget (15,000 bytes) fits one 12 KB multibyte entry (~4,000 chars) but not two (~24 KB).
    const tightBudget = 15_000
    const tight = openingBrief(
      sealedTwo,
      (page, shown, total) => ({ page, shown, total }),
      tightBudget,
    )
    assert.deepEqual(tight.entries, [multi.entries[0]!])
    assert.deepEqual(tight.rest, { page: 1, shown: 1, total: multi.entries.length })
    assert.isAtMost(Buffer.byteLength(JSON.stringify(tight), 'utf8'), tightBudget)
    const withOneMore = {
      ...tight,
      entries: multi.entries.slice(0, 2),
      rest: { page: 2, shown: 2, total: multi.entries.length },
    }
    assert.isAbove(Buffer.byteLength(JSON.stringify(withOneMore), 'utf8'), tightBudget)

    // When every page of a multi-page brief is inline and fits, rest is null.
    const fullMulti = sealBrief(multi, multiPages, multiPages.length)
    const fitsAll = openingBrief(
      fullMulti,
      (page, shown, total) => ({ page, shown, total }),
      1024 * 1024,
    )
    assert.deepEqual(fitsAll.entries, multi.entries)
    assert.isNull(fitsAll.rest)
  })
})
