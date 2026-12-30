import { randomUUID } from 'node:crypto'
import { testCleanup } from '@invimport/test-kit'
import type { StageProposalDto } from '@invimport/contracts'
import type { Pool } from 'pg'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { transaction } from '#/db/database.ts'
import { sealed } from './model.ts'
import { addProposal, addSessionMessage } from './writes.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import { seedJobRows } from '#test/support/job-rows.ts'
import { proposalsNamingSources } from '#test/support/named-sources.ts'

useSystemClock()

/** What the staleness queries find in a sealed value today, each source by its kind and id. */
const SOURCES_IN_VALUE = `
  SELECT found.relation, found.source->>'kind' AS kind,
    COALESCE(found.source->>'evidence_observation_id', found.source->>'version_id',
      found.source->>'note_id', found.source->>'inbox_item_id', found.source->>'proposal_id',
      found.source->>'lot_id') AS id,
    CASE WHEN found.source->>'kind'='observation_set' THEN found.source->>'version' END AS version
  FROM processing_proposal p
  CROSS JOIN LATERAL (
    SELECT 'relied' AS relation, jsonb_array_elements(p.relies_on->'sources') AS source
    UNION ALL
    SELECT 'cited', jsonb_path_query(convert_from(p.value_bytes,'UTF8')::jsonb, 'lax $.**.sources[*]')
    UNION ALL
    SELECT 'cited', jsonb_path_query(convert_from(p.value_bytes,'UTF8')::jsonb, 'lax $.datasheet.version')
    UNION ALL
    SELECT 'marked', jsonb_build_object('kind','evidence_observation','evidence_observation_id',m)
    FROM jsonb_path_query(convert_from(p.value_bytes,'UTF8')::jsonb, 'lax $.markings[*].observation_id') m
  ) found
  WHERE p.id=$1 AND found.source->>'kind'<>'web_page'`

interface Named {
  relation: string
  kind: string
  id: string
  version: string | null
}

const source = (row: Named) => [row.kind, row.id, row.version ?? ''].join(' ')
const sourcesOf = (rows: Named[], relation?: string) =>
  [...new Set(rows.filter((row) => !relation || row.relation === relation).map(source))].sort()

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
  test('an output of each kind is linked to every source the queries find in its value', async (t) => {
    const { pool, attemptId } = await attempt(t)
    for (const [index, proposal] of proposalsNamingSources().entries()) {
      const id = await publish(pool, attemptId, proposal, BigInt(index + 1))
      const links = await linksOf(pool, id)
      const found = (await pool.query<Named>(SOURCES_IN_VALUE, [id])).rows

      const version = proposal.schema_version
      assert.deepEqual(sourcesOf(links, 'relied'), sourcesOf(found, 'relied'), version)
      assert.deepEqual(sourcesOf(links, 'marked'), sourcesOf(found, 'marked'), version)
      // An Examine value's reference is found in the value too, but is linked only as relied on.
      assert.deepEqual(sourcesOf(links), sourcesOf(found), version)
      assert.isAbove(sourcesOf(links, 'cited').length, 0, version)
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
