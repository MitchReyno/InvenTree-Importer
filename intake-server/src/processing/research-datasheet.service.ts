import type { PoolClient } from 'pg'
import type { ResearchDatasheet } from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import { verifyBytes } from '#/db/authority.ts'
import { selectCurrentLotProposals, selectLotProposals } from './proposals.repository.ts'

/**
 * The datasheet of the newest `research/1` proposal among these, newest first. Once that one is
 * stale there is none: the one it replaced doesn't count again.
 */
function datasheetOf(
  rows: readonly { value_bytes: Buffer; value_digest: Buffer; stale: boolean }[],
) {
  for (const row of rows) {
    verifyBytes(row.value_bytes, row.value_digest)
    const value = strictJson(row.value_bytes.toString('utf8')) as {
      schema_version?: unknown
      datasheet?: ResearchDatasheet
    }
    if (value.schema_version === 'research/1') {
      return row.stale ? undefined : value.datasheet
    }
  }
  return undefined
}

/** Research's datasheet for the lot under the outcome and identity a validation recorded. */
export async function researchDatasheet(
  client: PoolClient,
  lotId: string,
  facts: { outcome_revision: string; identity_revision: string },
) {
  return datasheetOf((await selectLotProposals(client, lotId, facts)).rows)
}

/** Research's datasheet for the lot as Match has it now. */
export async function currentDatasheet(client: PoolClient, lotId: string) {
  return datasheetOf((await selectCurrentLotProposals(client, lotId)).rows)
}

/** The web address of Research's datasheet for the lot as Match has it now. */
export async function currentDatasheetUrl(client: PoolClient, lotId: string) {
  return (await currentDatasheet(client, lotId))?.url
}
