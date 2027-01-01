import type { PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { processingProposalLinks } from './schema.ts'

export function insertProposalLinks(
  client: PoolClient,
  rows: (typeof processingProposalLinks.$inferInsert)[],
) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingProposalLinks).values(rows))
}

type Link = typeof processingProposalLinks.$inferSelect

// The fragments below take SQL expressions supplied by repositories. Query data stays parameterized.

/** Whether the proposal `id` names is not stale. */
export const notStaleSql = (id: string) =>
  `NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=${id})`

/**
 * Whether a proposal names any of these sources in one of these ways: `ids` is a SQL array of the
 * ids of one kind, and an observation set's is its lot.
 */
export function namesSql(
  proposal: string,
  relations: readonly Link['relation'][],
  kind: Link['kind'],
  ids: string,
) {
  const ways = relations.map((relation) => `'${relation}'`).join(',')
  return `EXISTS (SELECT 1 FROM public.processing_proposal_link named
    WHERE named.proposal_id=${proposal} AND named.relation IN (${ways})
      AND named.kind='${kind}' AND named.source_id=ANY(${ids}))`
}

/**
 * The recursive table `rests(root, id)`: each proposal of `seed`, a query giving `id`, with every
 * proposal it rests on, itself included. It goes through stale ones.
 */
export const restsOnSql = (seed: string) => `rests(root, id) AS (
    SELECT seed.id, seed.id FROM (${seed}) seed
    UNION
    -- UNION keeps each pair once, so a cycle ends.
    SELECT r.root, l.source_id FROM rests r
    JOIN public.processing_proposal_link l
      ON l.proposal_id=r.id AND l.relation='relied' AND l.kind='proposal'
  )`

/**
 * The recursive table `built(id)`: the proposals of `seed`, a query giving `id`, with every one
 * resting on them. Whether it goes through a stale proposal is each caller's to say.
 */
export const builtOnSql = (seed: string, { throughStale }: { throughStale: boolean }) =>
  `built(id) AS (
    SELECT seed.id FROM (${seed}) seed
    UNION
    -- UNION keeps each proposal once, so a cycle ends.
    SELECT l.proposal_id FROM built b
    JOIN public.processing_proposal_link l
      ON l.source_id=b.id AND l.relation='relied' AND l.kind='proposal'
    ${throughStale ? '' : `WHERE ${notStaleSql('l.proposal_id')}`}
  )`
