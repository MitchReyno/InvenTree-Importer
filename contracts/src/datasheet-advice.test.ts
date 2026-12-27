import { assert, describe, test } from 'vitest'
import {
  datasheetAdvice,
  datasheetFetch,
  fetchedCopiesOf,
  foundDatasheet,
  largeVersionsOf,
  smallerFileAdvice,
  WITHOUT_DATASHEET,
  type FoundDatasheet,
  type ResearchDatasheet,
} from './datasheet-advice.ts'
import {
  INVENTREE_UPLOAD_LIMIT_BYTES,
  type MediaEvidenceDto,
  type MediaVersionDto,
} from './media.ts'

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

describe('datasheetAdvice', () => {
  const PLACE = 'as the Part’s attachment in Lots.'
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
      { kind: 'address' },
      `Use Fetch PDF on the Part’s record or add the PDF in Capture, then choose it ${PLACE}`,
      `Use Fetch PDF on the Part’s record or add the PDF in Capture, then confirm the Part and choose it ${PLACE}`,
    ],
    [
      'a copy being checked',
      { kind: 'address', copy: { state: 'preparing' } },
      `Once it is ready, choose it ${PLACE}`,
      `Once it is ready, confirm the Part and choose it ${PLACE}`,
    ],
    [
      'a copy InvenTree takes',
      { kind: 'address', copy: { state: 'usable' } },
      `. Choose it, or pages cut from it in Capture, ${PLACE}`,
      `. Confirm the Part, then choose it, or pages cut from it in Capture, ${PLACE}`,
    ],
    [
      'a copy it refuses',
      { kind: 'address', copy: { state: 'usable', too_large: true } },
      `over 10 MiB, the most InvenTree takes. ${CUT} choose them ${PLACE}`,
      `over 10 MiB, the most InvenTree takes. ${CUT} confirm the Part and choose them ${PLACE}`,
    ],
    [
      'a copy nothing can open',
      { kind: 'address', copy: { state: 'unusable' } },
      `Fetch it again or add another PDF in Capture, then choose it ${PLACE}`,
      `Fetch it again or add another PDF in Capture, then confirm the Part and choose it ${PLACE}`,
    ],
  ]

  test('ends in the Part’s attachment, with the Part confirmed first and a large file cut', () => {
    for (const [name, found, withPart, without] of cases) {
      assert.isTrue(datasheetAdvice(found, true).endsWith(withPart), name)
      assert.isTrue(datasheetAdvice(found, false).endsWith(without), `${name}, no Part`)
      // An issue's message holds 256 characters.
      assert.isAtMost(`${datasheetAdvice(found, true)} ${WITHOUT_DATASHEET}`.length, 256, name)
    }
  })

  test('a file beats an address beside it, and an address follows the copy the record offers', () => {
    const file = { version: { version_id: 'large-v' } }
    const large = largeVersionsOf({
      evidence: [fetched('large', '', 'ready', { byte_size: OVER }), fetched('fits', '', 'ready')],
    })
    assert.deepEqual([...large], [['large-v', 'original']])
    assert.deepEqual(foundDatasheet({ url, ...file }, undefined, large), {
      kind: 'file',
      tooLarge: true,
    })
    assert.deepEqual(foundDatasheet({ version: { version_id: 'fits-v' } }, undefined, large), {
      kind: 'file',
      tooLarge: false,
    })

    const copy = { evidence_id: 'new', state: 'usable' as const }
    const given: Record<string, ResearchDatasheet> = { b: { url, ...file }, c: { url } }
    const datasheetOf = (lot: string) => given[lot]
    const offer = datasheetFetch(['a', 'b', 'c'], datasheetOf, new Map([[url, copy]]))
    assert.deepEqual(offer, { lot_id: 'c', url, copy })
    assert.deepEqual(foundDatasheet({ url }, offer, large), { kind: 'address', copy })
    assert.deepEqual(foundDatasheet({ url }, { lot_id: 'c', url }, large), { kind: 'address' })
    assert.isUndefined(datasheetFetch(['a', 'b'], datasheetOf, new Map()))
  })

  test('only a PDF is cut, and pages already cut are cut shorter', () => {
    const advice = (kind: MediaVersionDto['kind'], media_type: MediaVersionDto['media_type']) =>
      smallerFileAdvice({ kind, media_type })
    assert.match(advice('original', 'application/pdf'), /^Cut out the pages/)
    assert.match(advice('derived', 'application/pdf'), /^Cut fewer pages/)
    assert.strictEqual(advice('derived', 'image/png'), 'Choose a smaller file.')
  })
})
