import type { CaptureSnapshotDto } from '@invimport/contracts'
import { captureLot } from '@invimport/contracts/testing'
import { id } from './records-stage'

/**
 * A batch's lots once one is split in two: it is retired, and its halves take its place
 * (`splitLot`, intake-server/src/capture/operator-commands.service.ts).
 */
export function splitLot(lots: CaptureSnapshotDto['lots'], lotId: string) {
  const halves = [1, 2].map((half) =>
    captureLot({
      id: id(1200 + half),
      label: `Half ${half}`,
      contribution_key: id(1210 + half),
      part_subject_id: lots.find((lot) => lot.id === lotId)!.part_subject_id,
      quantity: { mode: 'set', value: '1' },
    }),
  )
  return [...lots.map((lot) => (lot.id === lotId ? { ...lot, retired: true } : lot)), ...halves]
}
