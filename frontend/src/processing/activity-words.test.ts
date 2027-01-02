import { describe, expect, it } from 'vitest'
import type { BatchActivityEntryDto, SessionHistoryLinkDto } from '@invimport/contracts'
import { activityHeadline } from './activity-words'

type Entry = BatchActivityEntryDto['entry']
type Move = NonNullable<Extract<Entry['details'], { kind: 'regroup' }>['moves']>[number]

const id = (n: number) => `20000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const lot = (n: number, label: string): SessionHistoryLinkDto => ({
  kind: 'lot',
  lot_id: id(n),
  label,
})

const PACKET_A = lot(1, 'Packet A')
const PACKET_B = lot(2, 'Packet B')
const PACKET_C = lot(3, 'Packet C')
const GONE_LOT: SessionHistoryLinkDto = { kind: 'gone', target: 'lot', label: 'Packet A' }
const QUESTION: SessionHistoryLinkDto = { kind: 'question', question_id: id(9), label: 'How many?' }

/** The headline of one entry as a line of text, its links in square brackets. */
function line(
  details: object,
  { links = [] as SessionHistoryLinkDto[], stage = 'examine', summary = '' } = {},
) {
  // The words read only what the entry did, its links and its summary.
  const item = { stage, entry: { details, links, summary } } as unknown as BatchActivityEntryDto
  const { lead, parts } = activityHeadline(item, 'Examine')
  return (
    lead +
    parts
      .map((part) =>
        typeof part === 'string'
          ? part
          : `[${'label' in part.link ? part.link.label : part.link.kind}]`,
      )
      .join('')
  )
}

describe('activityHeadline', () => {
  it.each([
    [
      {
        schema_version: 'examine-identity/2',
        candidates: [{ mpn: 'HEF4016BP', confidence: 'high' }],
      },
      'Examine identified HEF4016BP for [Packet A]',
    ],
    [
      { schema_version: 'examine-facts/1', quantity: { value: '1' }, packaging: { value: {} } },
      'Examine recorded quantity and packaging for [Packet A]',
    ],
    [{ schema_version: 'images/1', images: [{}, {}] }, 'Examine chose 2 images for [Packet A]'],
  ])('says what a step proposed, and for which lot: %o', (proposal, expected) => {
    expect(line({ kind: 'proposal', proposal }, { links: [PACKET_A] })).toBe(expected)
  })

  it.each([
    [undefined, 'Examine kept its earlier work for [Packet A]'],
    [['images'], 'Examine updated its earlier work for [Packet A]'],
  ])('says an output was carried over, not found again: changed %o', (patched_fields, expected) => {
    const proposal = { schema_version: 'images/1', images: [{}, {}] }
    const details = { kind: 'proposal', proposal, kept_from: id(8), patched_fields }

    expect(line(details, { links: [PACKET_A] })).toBe(expected)
  })

  it('names a lot that has gone since', () => {
    const details = { kind: 'proposal', proposal: { schema_version: 'images/1', images: [{}] } }

    expect(line(details, { links: [QUESTION, GONE_LOT] })).toBe(
      'Examine chose 1 image for [Packet A]',
    )
  })

  it.each([
    ['formed', 'Examine formed [Packet A]'],
    ['extended', 'Examine extended [Packet A]'],
    ['suggested', 'Examine suggested changes to [Packet A]'],
    ['unchanged', 'Examine proposed no change to [Packet A]'],
    [null, 'Examine proposed [Packet A]'],
  ])('says what became of a lot: %s', (outcome, expected) => {
    expect(line({ kind: 'lot', outcome }, { links: [PACKET_A] })).toBe(expected)
  })

  it('says what was observed, where, and links the map', () => {
    const photo: SessionHistoryLinkDto = {
      kind: 'capture_evidence',
      evidence_id: id(4),
      version_id: id(5),
      page: 1,
      label: 'Photo 1',
    }

    expect(line({ kind: 'observation' }, { links: [photo, { kind: 'map' }] })).toBe(
      'Examine recorded an observation in [Photo 1] · [map]',
    )
    expect(line({ kind: 'observation' })).toBe('Examine recorded an observation')
  })

  it('leads from an answer to its lot, or to its question when it is about the batch', () => {
    const answer = (links: SessionHistoryLinkDto[], summary = 'You answered: 380 counted') =>
      line({ kind: 'answer' }, { links, summary })

    expect(answer([QUESTION, PACKET_A])).toBe('You answered 380 counted for [Packet A]')
    expect(answer([QUESTION])).toBe('You answered 380 counted to [How many?]')
    expect(answer([], 'Answered')).toBe('You answered')
  })

  it('links the question asked', () => {
    expect(line({ kind: 'question' }, { links: [QUESTION] })).toBe('Examine asked [How many?]')
  })

  it('gives anything else in its own summary', () => {
    expect(line({ kind: 'chat' }, { summary: 'Try the label' })).toBe('Examine Try the label')
  })

  describe('of a regroup', () => {
    const move = (outcome: Move['outcome'], to: number, observation: number): Move => ({
      observation_id: id(observation),
      from_lot_id: null,
      to_lot_id: id(to),
      outcome,
    })

    const links = [PACKET_A, PACKET_B, PACKET_C]

    const regroup = (moves: Move[] | undefined, lot_ids: string[] = []) =>
      line({ kind: 'regroup', moves, lot_ids }, { links })

    it('counts what moved, and names each lot it went to once', () => {
      expect(regroup([move('applied', 1, 20)])).toBe('Examine moved 1 observation to [Packet A]')
      expect(
        regroup([move('applied', 1, 20), move('applied', 1, 21), move('applied', 2, 22)]),
      ).toBe('Examine moved 3 observations to [Packet A] and [Packet B]')
      expect(regroup([1, 2, 3].map((to) => move('applied', to, 20 + to)))).toBe(
        'Examine moved 3 observations to [Packet A], [Packet B] and [Packet C]',
      )
    })

    it('tells every outcome, the one that changed most first', () => {
      expect(
        regroup([move('unchanged', 3, 20), move('suggested', 2, 21), move('applied', 1, 22)]),
      ).toBe(
        'Examine moved 1 observation to [Packet A], and suggested moving 1 observation to [Packet B], and left 1 observation in place in [Packet C]',
      )
      expect(regroup([move('unchanged', 3, 20)])).toBe(
        'Examine left 1 observation in place in [Packet C]',
      )
    })

    it('says a lot is no longer in Review, not whose link it had', () => {
      expect(regroup([move('applied', 8, 20)])).toBe(
        'Examine moved 1 observation to a lot no longer in Review',
      )
    })

    it('names only the lots of one recorded before its moves were kept', () => {
      expect(regroup(undefined, [id(1), id(2)])).toBe(
        'Examine regrouped observations into [Packet A] and [Packet B]',
      )
    })
  })
})
