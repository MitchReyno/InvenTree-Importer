import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, MatchKeyDto } from '@invimport/contracts'
import { partDraftGiven } from '#/capture/reads.service.ts'
import { namesCompany, operatorKeys } from './keys.ts'
import { decodeIdentity, operatorKeysOf, type MatchRow } from './state.service.ts'

type Lot = CaptureSnapshotDto['lots'][number]

/**
 * The operator's identifiers their lot keeps after a New Part decision moved it to an empty draft:
 * those Match holds, until that draft is first given one. Undefined when the draft decides, as it
 * does after the operator moves the lot themselves. A draft's name replaces only another bare name,
 * which is gone once that draft is cleared.
 */
export async function keptIdentifiers(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  lot: Lot,
  row: MatchRow | undefined,
): Promise<MatchKeyDto[] | undefined> {
  const part = snapshot.parts.find((item) => item.id === lot.part_subject_id)
  // Only a decision binds the lot to a Part no search was asked for.
  const moved = row && part && part.id === row.binding.part_subject_id && !row.binding.part_pk
  if (!moved || part.choice.mode === 'set' || operatorKeys(snapshot, lot).some(namesCompany)) {
    return undefined
  }
  const held = await operatorKeysOf(client, row.lotId, decodeIdentity(row))
  const given = await partDraftGiven(client, snapshot.id, part.id)
  return (held.some(namesCompany) ? given.identifier : given.name) ? undefined : held
}
