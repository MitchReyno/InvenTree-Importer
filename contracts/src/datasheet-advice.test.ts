import { assert, describe, test } from 'vitest'
import {
  datasheetAdvice,
  fetchedCopiesOf,
  foundDatasheet,
  largeVersionsOf,
  smallerFileAdvice,
  WITHOUT_DATASHEET,
  type FetchedCopies,
  type FoundDatasheet,
  type ResearchDatasheet,
} from './datasheet-advice.ts'
import {
  INVENTREE_UPLOAD_LIMIT_BYTES,
  type MediaEvidenceDto,
  type MediaVersionDto,
} from './media.ts'

type FetchedCopy = FetchedCopies extends ReadonlyMap<string, infer Copy> ? Copy : never

const url = 'https://example.com/mcu.pdf'
const LIMIT = String(INVENTREE_UPLOAD_LIMIT_BYTES)
const OVER = String(INVENTREE_UPLOAD_LIMIT_BYTES + 1)

function fetched(
  id: string,
  at: string,
  state: MediaVersionDto['state'],
  { from = url, byte_size = LIMIT } = {},
) {
  const original = {
    id: `${id}-v`,
    kind: 'original',
    media_type: 'application/pdf',
    state,
    byte_size,
  }
  return {
    id,
    fetched_from: { url: from, fetched_at: at },
    versions: [original as MediaVersionDto],
  } as MediaEvidenceDto
}

describe('fetchedCopiesOf', () => {
  test('gives the newest copy of each address, and whether it can be chosen', () => {
    const uploaded = { ...fetched('u', '', 'ready'), fetched_from: undefined }
    const from = (name: string) => ({ from: `https://example.com/${name}.pdf` })
    const copies = fetchedCopiesOf({
      evidence: [
        fetched('new', '2026-12-02T00:00:00.000Z', 'limit_exceeded'),
        fetched('old', '2026-12-01T00:00:00.000Z', 'malformed'),
        fetched('queued', '2026-12-01T00:00:00.000Z', 'queued', { ...from('a'), byte_size: OVER }),
        fetched('locked', '2026-12-01T00:00:00.000Z', 'encrypted', from('b')),
        fetched('large', '2026-12-01T00:00:00.000Z', 'ready', { ...from('c'), byte_size: OVER }),
        uploaded,
      ],
    })
    assert.deepEqual(Object.fromEntries(copies), {
      [url]: { evidence_id: 'new', state: 'usable' },
      'https://example.com/a.pdf': { evidence_id: 'queued', state: 'preparing' },
      'https://example.com/b.pdf': { evidence_id: 'locked', state: 'unusable' },
      'https://example.com/c.pdf': { evidence_id: 'large', state: 'usable', too_large: true },
    })
  })
})

/** An address to fetch, with its newest copy if there is one. */
const address = (copy?: Pick<FetchedCopy, 'state' | 'too_large'>): FoundDatasheet => ({
  kind: 'address',
  fetch: { lot_id: 'lot', url, ...(copy ? { copy: { evidence_id: 'copy', ...copy } } : {}) },
})

describe('datasheetAdvice', () => {
  const PLACE = 'as the attachment under “Edit shared Part” in Lots.'
  const CUT = 'Cut out the pages you need in Capture, then'
  const cases: readonly (readonly [string, FoundDatasheet, string, string])[] = [
    [
      'a file InvenTree takes',
      { kind: 'file', tooLarge: false },
      `. Choose it, or pages cut from it in Capture, ${PLACE}`,
      `. Confirm the Part, then choose it, or pages cut from it in Capture, ${PLACE}`,
    ],
    [
      'a file it refuses',
      { kind: 'file', tooLarge: true },
      `, but it is over 10 MiB, the most InvenTree takes. ${CUT} choose them ${PLACE}`,
      `, but it is over 10 MiB, the most InvenTree takes. ${CUT} confirm the Part and choose them ${PLACE}`,
    ],
    [
      'an address',
      address(),
      `Use Fetch PDF on this record or add the PDF in Capture, then choose it ${PLACE}`,
      `Use Fetch PDF on this record or add the PDF in Capture, then confirm the Part and choose it ${PLACE}`,
    ],
    [
      'a datasheet with neither',
      { kind: 'neither' },
      `gave no PDF or web address for it. Add the PDF in Capture, then choose it ${PLACE}`,
      `gave no PDF or web address for it. Add the PDF in Capture, then confirm the Part and choose it ${PLACE}`,
    ],
    [
      'a copy being checked',
      address({ state: 'preparing' }),
      `Once it is ready, choose it ${PLACE}`,
      `Once it is ready, confirm the Part and choose it ${PLACE}`,
    ],
    [
      'a copy InvenTree takes',
      address({ state: 'usable' }),
      `. Choose it, or pages cut from it in Capture, ${PLACE}`,
      `. Confirm the Part, then choose it, or pages cut from it in Capture, ${PLACE}`,
    ],
    [
      'a copy it refuses',
      address({ state: 'usable', too_large: true }),
      `over 10 MiB, the most InvenTree takes. ${CUT} choose them ${PLACE}`,
      `over 10 MiB, the most InvenTree takes. ${CUT} confirm the Part and choose them ${PLACE}`,
    ],
    [
      'a copy nothing can open',
      address({ state: 'unusable' }),
      `Fetch it again or add another PDF in Capture, then choose it ${PLACE}`,
      `Fetch it again or add another PDF in Capture, then confirm the Part and choose it ${PLACE}`,
    ],
  ]

  test('ends in the Part’s attachment, with the Part confirmed first and a large file cut', () => {
    for (const [name, found, withPart, without] of cases) {
      const onRecord = datasheetAdvice(found, { readOn: 'record' })
      assert.isTrue(onRecord.endsWith(withPart), name)
      const noPart = datasheetAdvice(found, { hasPart: false, readOn: 'record' })
      assert.isTrue(noPart.endsWith(without), `${name}, no Part`)
      // Read away from the record, only the button's place is worded otherwise.
      const elsewhere = datasheetAdvice(found, { readOn: 'elsewhere' })
      const place = elsewhere.replace('on the Part’s record', 'on this record')
      assert.deepEqual([place, elsewhere !== onRecord], [onRecord, name === 'an address'], name)
      // An issue's message holds 256 characters.
      assert.isAtMost(`${elsewhere} ${WITHOUT_DATASHEET}`.length, 256, name)
    }
  })

  test('only a PDF is cut, and pages already cut are cut shorter', () => {
    const advice = (kind: MediaVersionDto['kind'], media_type: MediaVersionDto['media_type']) =>
      smallerFileAdvice({ kind, media_type })
    assert.match(advice('original', 'application/pdf'), /^Cut out the pages/)
    assert.match(advice('derived', 'application/pdf'), /^Cut fewer pages/)
    assert.strictEqual(advice('derived', 'image/png'), 'Choose a smaller file.')
  })
})

describe('foundDatasheet', () => {
  const evidence = [
    fetched('large', '', 'ready', { byte_size: OVER }),
    fetched('other', '', 'ready', { byte_size: OVER }),
    fetched('fits', '', 'ready'),
  ]
  const large = largeVersionsOf({ evidence })
  const copy = { evidence_id: 'new', state: 'usable' as const }
  const files = {
    copies: new Map([[url, copy]]),
    large,
    kinds: new Map([['photo-v', 'photo' as const]]),
  }
  const file = (name: string) => ({ version: { version_id: `${name}-v` } })
  const other = 'https://example.com/other.pdf'
  /** Lots `0`, `1` and so on, each with what its Research gave. */
  const found = (...given: (ResearchDatasheet | undefined)[]) =>
    foundDatasheet([...given.keys()].map(String), (lot) => given[Number(lot)], files)

  test('names a file before an address and an address before neither, in any order of the lots', () => {
    assert.deepEqual([...large.keys()], ['large-v', 'other-v'])
    const orders: [FoundDatasheet['kind'], ResearchDatasheet[]][] = [
      ['file', [{ url: other }, {}, { url, ...file('fits') }]],
      ['address', [{}, { url }]],
      ['neither', [{}, {}]],
    ]
    for (const [kind, given] of orders) {
      for (const order of [given, given.toReversed()]) {
        assert.strictEqual(found(undefined, ...order)?.kind, kind)
      }
    }
    assert.isUndefined(found(undefined, undefined))
    assert.isUndefined(found())
  })

  test('takes the first address, with its own copy', () => {
    assert.deepEqual(found({}, { url }, { url: other }), {
      kind: 'address',
      fetch: { lot_id: '1', url, copy },
    })
    assert.deepEqual(found({ url: other }, { url }), {
      kind: 'address',
      fetch: { lot_id: '0', url: other },
    })
  })

  test('calls a file too large only when no lot has one InvenTree takes', () => {
    assert.deepEqual(found(file('large'), file('other')), { kind: 'file', tooLarge: true })
    assert.deepEqual(found(file('large'), file('fits')), { kind: 'file', tooLarge: false })
  })

  test('a photo of a page is no datasheet file', () => {
    assert.deepEqual(found(file('photo')), { kind: 'neither' })
    assert.strictEqual(found({ url, ...file('photo') })?.kind, 'address')
  })
})
