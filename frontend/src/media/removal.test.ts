import { describe, expect, it } from 'vitest'
import { captureLot, captureSnapshot, nextCapture } from '@invimport/contracts/testing'
import { mediaId, photoEvidence } from '#/test/media-evidence'
import {
  approvalRefusal,
  attachmentLabel,
  bulkApprovalRefusal,
  fileNames,
  itemImpact,
  joinNames,
  subjectLabel,
} from './removal'

const LOT = mediaId(0xa1)
const batch = nextCapture(captureSnapshot(), { events: 1, batch: 1 }, (read) => ({
  ...read,
  lots: [captureLot({ id: LOT, label: 'Packet A' })],
}))
const PINNED = { pinned_by: { approval_id: mediaId(9), approved_at: '2026-11-24T12:00:00.000Z' } }

const label = (item: { label: string }) => item.label

describe('removal', () => {
  it('refuses a file an approval used, by the day it did', () => {
    const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(
      new Date(PINNED.pinned_by.approved_at),
    )

    expect(approvalRefusal(photoEvidence(1, 'a.jpg'))).toBeNull()
    expect(approvalRefusal(photoEvidence(1, 'a.jpg', PINNED))).toBe(
      `Used by the approval on ${day}. It stays as the record of what was added.`,
    )
  })

  it('names the files that keep a selection from being deleted', () => {
    const [free, first, second] = [
      photoEvidence(1, 'a.jpg'),
      photoEvidence(2, 'b.jpg', PINNED),
      photoEvidence(3, 'c.jpg', PINNED),
    ]

    expect(bulkApprovalRefusal([free], label)).toBeNull()
    expect(bulkApprovalRefusal([free, first], label)).toMatch(/^b\.jpg was used by an approval\./)
    expect(bulkApprovalRefusal([first, free, second], label)).toMatch(/^b\.jpg and c\.jpg were /)
  })

  it('reads what a delete changes, and nothing where the read says nothing', () => {
    const selected_attachment_of = [{ subject_id: LOT, destination: 'lot_attachment' as const }]
    const linked = photoEvidence(1, 'a.jpg', {
      lot_ids: [LOT],
      sole_evidence_lot_ids: [LOT],
      selected_attachment_of,
    })

    expect(itemImpact(linked)).toEqual({
      lot_ids: [LOT],
      sole_evidence_lot_ids: [LOT],
      selected_attachment_of,
    })
    expect(itemImpact(photoEvidence(1, 'a.jpg'))).toEqual({
      lot_ids: [],
      sole_evidence_lot_ids: [],
      selected_attachment_of: [],
    })
  })

  it('names what an attachment is on, even a lot this view lacks', () => {
    expect(attachmentLabel(batch, { subject_id: LOT, destination: 'lot_attachment' })).toBe(
      'Packet A · Lot attachment',
    )
    expect(attachmentLabel(batch, { subject_id: LOT, destination: 'part_attachment' })).toBe(
      'Packet A · Part attachment',
    )
    expect(subjectLabel(batch, mediaId(9))).toBe('A lot not in this view')
    const retired = {
      ...batch,
      lots: batch.lots.map((lot) => ({ ...lot, retired: true as const })),
    }
    expect(subjectLabel(retired, LOT)).toBe('A lot not in this view')
  })

  it('joins names as a sentence does, and numbers files over the deleted ones', () => {
    expect([[], ['A'], ['A', 'B'], ['A', 'B', 'C']].map(joinNames)).toEqual([
      '',
      'A',
      'A and B',
      'A, B and C',
    ])
    expect([
      ...fileNames({
        evidence: [photoEvidence(1, 'a.jpg')],
        removed: [
          {
            id: mediaId(2),
            label: 'a.jpg',
            preview_id: null,
            removed_revision: '2',
            removed_at: '2026-11-24T12:00:00.000Z',
            position: 0,
            removed_versions: [{ id: mediaId(20), kind: 'original', media_type: 'image/jpeg' }],
          },
        ],
      }).values(),
    ]).toEqual(['a.jpg (1)', 'a.jpg (2)'])
  })
})
