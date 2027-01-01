import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, MatchKeyDto } from '@invimport/contracts'
import { partDraftVersions } from '#/capture/reads.service.ts'
import { draftGives, namesCompany, operatorKeys } from './keys.ts'
import { searchedForExamine } from './searches.repository.ts'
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
  // Its saved versions say so too: a draft that confirms something now saves reading them.
  if (!moved || part.choice.mode === 'set' || operatorKeys(snapshot, lot).some(namesCompany)) {
    return undefined
  }
  const versions = await partDraftVersions(client, snapshot.id, part.id)
  const given = versions.map(({ name, mpn, sku }) =>
    draftGives({ name: name ?? undefined, mpn: mpn ?? undefined, sku: sku ?? undefined }),
  )
  if (given.some(({ mpn, sku }) => mpn ?? sku)) {
    return undefined
  }
  // TODO(#1325): these can be Examine's, taken as the operator's when the lot's photos left.
  if (await searchedForExamine(client, row.lotId)) {
    return undefined
  }
  const held = await operatorKeysOf(client, row.lotId, decodeIdentity(row))
  return !held.some(namesCompany) && given.some(({ name }) => name) ? undefined : held
}
