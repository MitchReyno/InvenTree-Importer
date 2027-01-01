import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, MatchKeyDto } from '@invimport/contracts'
import { partIdentifierGiven } from '#/capture/reads.service.ts'
import { namesCompany, operatorKeys } from './keys.ts'
import { decodeIdentity, operatorKeysOf, type MatchRow } from './state.service.ts'

type Lot = CaptureSnapshotDto['lots'][number]

/**
 * The operator's identifiers their lot keeps after a New Part decision moved it to an empty draft:
 * those Match holds, until that draft is first given one. Undefined when the draft decides, as it
 * does after the operator moves the lot themselves. A draft's name replaces only another bare name.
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
  if (!moved || part.choice.mode === 'set') {
    return undefined
  }
  const drafted = operatorKeys(snapshot, lot)
  if (drafted.some(namesCompany) || (await partIdentifierGiven(client, snapshot.id, part.id))) {
    return undefined
  }
  const held = await operatorKeysOf(client, row.lotId, decodeIdentity(row))
  return drafted.length && !held.some(namesCompany) ? undefined : held
}
