import type { CaptureEditDto, ProposeLotArgsDto } from '@invimport/contracts'
import { LOTS } from './fake-manual-batch.ts'
import { BATCH } from './fake-manual-run.ts'
import { chosenOn } from './shown-regions.ts'
import { fakePhotoBatch, PHOTO, region } from './fake-photo-batch.ts'
import { captureService } from '#/capture/capture.service.ts'
import { proposeLot, recordObservation, regroup } from '#/capture/evidence-observations.service.ts'

export const [FIRST, SECOND] = LOTS as [string, string]
export const readings = (marking: string) => ({ markings: [marking], confidence: 'high' as const })

/** A batch the lead session formed, with what it and the operator then do. */
export function fakeLead() {
  const photo = fakePhotoBatch()
  photo.byAgent()
  const { client, config, pool, tables, writer } = photo
  const revision = () => String(tables.capture_batch![0]!.revision)
  const service = captureService(pool, config)
  let sent = 0
  const send = (change: CaptureEditDto['change'], expected_revision = revision()) => {
    sent += 1
    return service.edit(BATCH, `edit ${sent}`, { expected_revision, change })
  }
  const shown = async () => (await service.read(BATCH)).evidence_observations
  /** An edit as Review sends it, chosen on the batch as it is now. */
  const edit = async (change: Record<string, unknown>) =>
    send(chosenOn(await shown(), change) as CaptureEditDto['change'])
  const propose = (args: Partial<ProposeLotArgsDto> & { observation_ids: string[] }) =>
    proposeLot(client, writer, { base_revision: revision(), ...args })
  const move = (moves: [observation: string, lot: string][], base_revision = revision()) =>
    regroup(client, writer, {
      base_revision,
      moves: moves.map(([observation_id, to_lot_id]) => ({ observation_id, to_lot_id })),
    })
  const record = (change: object = {}) =>
    recordObservation(client, writer, {
      base_revision: revision(),
      evidence_version_id: PHOTO,
      region: region(5),
      readings: readings('NEW'),
      ...change,
    })
  return { ...photo, edit, move, propose, record, revision, send, shown }
}
