import { randomUUID } from 'node:crypto'
import { testCleanup } from '@invimport/test-kit'
import type { StageProposalDto } from '@invimport/contracts'
import type { Pool } from 'pg'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { transaction } from '#/db/database.ts'
import { sealed } from './model.ts'
import { proposalLinks } from './provenance.ts'
import { addProposal, addSessionMessage } from './writes.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import { seedJobRows } from '#test/support/job-rows.ts'
import { proposalsNamingSources } from '#test/support/named-sources.ts'

useSystemClock()

interface Named {
  relation: string
  kind: string
  id: string
  version: string | null
}

async function attempt(t: TestContext) {
  const db = await isolatedDatabase()
  testCleanup(t).after(() => db.dispose())
  await seedJobRows(
    { pool: db.pool, identity: await seedAuthority(db.pool) },
    {
      stage: 'research',
      profileId: 'synthetic-session/1',
      manifest: { schema_version: 'bench-intake-input/7' },
    },
  )
  const rows = await db.pool.query<{ id: string }>('SELECT id FROM processing_attempt')
  return { pool: db.pool, attemptId: rows.rows[0].id }
}

async function publish(pool: Pool, attemptId: string, proposal: StageProposalDto, sequence = 1n) {
  const id = randomUUID()
  const messageId = randomUUID()
  const value = sealed(proposal)
  await transaction(pool, async (client) => {
    await addSessionMessage(client, {
      id: messageId,
      attemptId,
      sequence,
      envelopeBytes: value.bytes,
      envelopeDigest: value.digest,
      disposition: 'accepted',
    })
    await addProposal(client, proposal, {
      id,
      attemptId,
      messageId,
      valueBytes: value.bytes,
      valueDigest: value.digest,
    })
  })
  return id
}

async function linksOf(pool: Pool, id: string) {
  const rows = await pool.query<Named>(
    `SELECT relation, kind, source_id::text AS id, version::text AS version
     FROM processing_proposal_link WHERE proposal_id=$1`,
    [id],
  )
  return rows.rows
}

describe('proposal links', () => {
  test('an output of each kind keeps a row for each link it has', async (t) => {
    const { pool, attemptId } = await attempt(t)
    for (const [index, proposal] of proposalsNamingSources().entries()) {
      const id = await publish(pool, attemptId, proposal, BigInt(index + 1))
      const expected = proposalLinks(proposal).map((link) => ({
        relation: link.relation,
        kind: link.kind,
        id: link.sourceId,
        version: link.version?.toString() ?? null,
      }))
      assert.sameDeepMembers(await linksOf(pool, id), expected, proposal.schema_version)
    }
  })

  test('links are kept once and never change', async (t) => {
    const { pool, attemptId } = await attempt(t)
    const id = await publish(pool, attemptId, proposalsNamingSources()[0])
    const [link] = await linksOf(pool, id)

    await expect(
      pool.query(
        `INSERT INTO processing_proposal_link(proposal_id,relation,kind,source_id,version)
         SELECT proposal_id,relation,kind,source_id,version FROM processing_proposal_link
         WHERE proposal_id=$1 AND source_id=$2`,
        [id, link.id],
      ),
    ).rejects.toMatchObject({ code: '23505' })
    for (const change of [
      'UPDATE processing_proposal_link SET version=2',
      'DELETE FROM processing_proposal_link',
    ]) {
      await expect(pool.query(change)).rejects.toMatchObject({ message: 'immutable_authority' })
    }
  })
})
