import { randomUUID } from 'node:crypto'
import { testCleanup } from '@invimport/test-kit'
import type {
  ProcessingFieldDto,
  ProcessingRelianceDto,
  StageProposalDto,
} from '@invimport/contracts'
import { examineIdentity } from '@invimport/contracts/testing'
import type { PoolClient } from 'pg'
import type { TestContext } from 'vitest'
import { transaction } from '#/db/database.ts'
import { sealed } from '#/processing/model.ts'
import { addProposal, addSessionMessage } from '#/processing/writes.service.ts'
import { isolatedDatabase, seedAuthority } from './database.ts'
import { seedJobRows } from './job-rows.ts'

type Relied = ProcessingRelianceDto['sources'][number]
const digest = 'a'.repeat(64)
const page = { kind: 'web_page' as const, url: 'https://example.com/part' }

export const aNote = (note_id: string) => ({ kind: 'note' as const, note_id, text_sha256: digest })
export const aFile = (version_id: string) => ({
  kind: 'media_version' as const,
  evidence_id: randomUUID(),
  version_id,
  sha256: digest,
})
export const anObservation = (evidence_observation_id: string): Relied => ({
  kind: 'evidence_observation',
  evidence_observation_id,
  revision: '1',
})
export const aSet = (lot_id: string, version: string): Relied => ({
  kind: 'observation_set',
  lot_id,
  version,
})
export const aProposal = (proposal_id: string): Relied => ({ kind: 'proposal', proposal_id })

export interface Named {
  /** The proposal's id, when another names it before it is published. */
  id?: string
  relied?: readonly Relied[]
  fields?: ProcessingFieldDto[]
  /** What it only cites, for a Research output. */
  cited?: readonly (ReturnType<typeof aNote> | ReturnType<typeof aFile>)[]
  datasheet?: ReturnType<typeof aFile>
  /** The observations its markings read: this makes it an Examine identity. */
  marked?: readonly string[]
}

/**
 * One job of a one-lot batch in a database of its own, whose attempt publishes bare proposals
 * naming sources.
 */
export async function linkedProposals(t: TestContext, stage: 'examine' | 'research' = 'research') {
  const db = await isolatedDatabase()
  testCleanup(t).after(() => db.dispose())
  const { pool } = db
  const identity = await seedAuthority(pool)
  await seedJobRows(
    { pool, identity },
    {
      stage,
      profileId: 'synthetic-session/1',
      manifest: { schema_version: 'bench-intake-input/7' },
    },
  )
  const { rows } = await pool.query<{ attempt: string; batch: string; lot: string }>(
    `SELECT a.id AS attempt, a.batch_id AS batch, l.id AS lot
     FROM processing_attempt a JOIN capture_lot l ON l.batch_id=a.batch_id`,
  )
  const [seeded] = rows
  let sequence = 0n

  /** Publishes a proposal, which by default relies on a note nothing else names. */
  async function publish({
    id = randomUUID(),
    relied = [aNote(randomUUID())],
    fields = ['identity'],
    cited = [],
    datasheet,
    marked,
  }: Named = {}) {
    const relies_on = { fields, sources: [...relied] }
    const proposal: StageProposalDto = marked
      ? examineIdentity({
          subject_id: seeded.lot,
          relies_on,
          sources: [aNote(randomUUID())],
          candidates: [],
          markings: marked.map((observation_id) => ({ observation_id, text: ['1N4148'] })),
        })
      : {
          schema_version: 'research/1',
          subject_id: seeded.lot,
          summary: 'Found.',
          sources: [page, ...cited],
          relies_on,
          ...(datasheet ? { datasheet: { version: datasheet, sources: [page] } } : {}),
        }
    const messageId = randomUUID()
    const value = sealed(proposal)
    sequence += 1n
    await transaction(pool, async (client) => {
      await addSessionMessage(client, {
        id: messageId,
        attemptId: seeded.attempt,
        sequence,
        envelopeBytes: value.bytes,
        envelopeDigest: value.digest,
        disposition: 'accepted',
      })
      await addProposal(client, proposal, {
        id,
        attemptId: seeded.attempt,
        messageId,
        valueBytes: value.bytes,
        valueDigest: value.digest,
      })
    })
    return id
  }

  return {
    pool,
    ...seeded,
    actor: identity.actor,
    publish,
    markStale: (id: string) =>
      pool.query(
        "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES($1,'source_superseded')",
        [id],
      ),
    /** Runs one repository query and gives the ids it finds, sorted. */
    ids: (query: (client: PoolClient) => Promise<{ rows: { id: string }[] }>) =>
      transaction(pool, async (client) => (await query(client)).rows.map((row) => row.id).sort()),
  }
}
