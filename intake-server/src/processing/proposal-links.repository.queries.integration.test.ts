import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { assert, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  aFile,
  aNote,
  anObservation,
  aProposal,
  aSet,
  linkedProposals,
} from '#test/support/linked-proposals.ts'
import {
  selectProposalsBuiltOn,
  selectProposalsCitingEvidence,
  selectProposalsCitingObservation,
  selectProposalsCitingProposals,
  selectProposalsOnObservations,
  selectStableLotIdentity,
} from './attempts/attempt-currentness.repository.ts'
import { selectProposalsOnObservationSet } from './attempts/attempt-state.repository.ts'
import { selectProposalsMovedOnMatch } from './attempts/attempts.repository.ts'
import {
  selectFailingProposals,
  selectProposalsOnPastSets,
  selectProposalsOnSetsHolding,
} from './inputs.repository.ts'
import { selectReliesOnMovedOutcome } from './match/match.repository.ts'

useSystemClock()

const sorted = (...ids: string[]) => [...ids].sort()

/** Rows whose owners these queries never read, so their foreign keys are left unchecked. */
const insertBare = (pool: Pool, sql: string, values: unknown[]) =>
  transaction(pool, async (client) => {
    await client.query('SET LOCAL session_replication_role = replica')
    await client.query(sql, values)
  })

type Linked = Awaited<ReturnType<typeof linkedProposals>>

/** A batch note, replaced by a later version of itself. */
async function replacedNote({ pool, batch, actor }: Linked) {
  const [first, later] = [randomUUID(), randomUUID()]
  await pool.query(
    `INSERT INTO capture_instruction(id,batch_id,version,text,actor_id)
     VALUES($1,$3,1,'Old',$4),($2,$3,2,'New',$4)`,
    [first, later, batch, actor],
  )
  return { first, later }
}

/** The lot's Match at outcome 2, with these proposals published under outcome 1. */
async function movedMatch({ pool, batch, lot }: Linked, under: readonly string[]) {
  await pool.query(
    `INSERT INTO processing_match(lot_id,batch_id,search_generation,outcome_revision,identity_revision,state,identity_bytes,binding)
     VALUES($1,$2,1,2,1,'clear','\\x7b7d',processing_match_binding($1))`,
    [lot, batch],
  )
  for (const id of under) {
    await pool.query(
      `INSERT INTO processing_proposal_match(proposal_id,lot_id,outcome_revision,identity_revision,binding)
       VALUES($1,$2,1,1,processing_match_binding($2))`,
      [id, lot],
    )
  }
}

const setVersion = ({ pool, lot }: Linked, version: number) =>
  pool.query('UPDATE capture_lot SET observation_set_version=$2 WHERE id=$1', [lot, version])

describe('what rests on a proposal', () => {
  test('is found at any depth, but not at or past a stale one', async (t) => {
    const linked = await linkedProposals(t)
    const { publish, batch, ids } = linked
    const root = await publish()
    const middle = await publish({ relied: [aProposal(root)] })
    const last = await publish({ relied: [aProposal(middle)] })
    const stale = await publish({ relied: [aProposal(root)] })
    await publish({ relied: [aProposal(stale)] })
    await publish()
    await linked.markStale(stale)

    assert.deepEqual(
      await ids((client) => selectProposalsBuiltOn(client, batch, [root])),
      sorted(root, middle, last),
    )
    // One level, which the cascade repeats.
    assert.deepEqual(await ids((client) => selectProposalsCitingProposals(client, root, [root])), [
      middle,
    ])
  })

  test('a cycle ends', async (t) => {
    const { publish, batch, ids } = await linkedProposals(t)
    const first = randomUUID()
    const second = await publish({ relied: [aProposal(first)] })
    await publish({ id: first, relied: [aProposal(second)] })

    assert.deepEqual(
      await ids((client) => selectProposalsBuiltOn(client, batch, [first])),
      sorted(first, second),
    )
  })

  test('a moved Match outcome reaches it through a stale one and round a cycle', async (t) => {
    const linked = await linkedProposals(t)
    const { publish, batch, ids } = linked
    const looped = randomUUID()
    const moved = await publish({ relied: [aProposal(looped)] })
    const stale = await publish({ relied: [aProposal(moved)] })
    await publish({ id: looped, relied: [aProposal(stale)] })
    const apart = await publish()
    await linked.markStale(stale)
    await movedMatch(linked, [moved])

    assert.deepEqual(
      await ids((client) => selectProposalsMovedOnMatch(client, batch)),
      sorted(moved, stale, looped),
    )
    const rests = async (id: string) =>
      transaction(
        linked.pool,
        async (client) => (await selectReliesOnMovedOutcome(client, [id])).rows[0]!.moved,
      )
    assert.isTrue(await rests(moved))
    assert.isTrue(await rests(looped))
    assert.isFalse(await rests(apart))
  })
})

describe('what a failing check finds', () => {
  const failures = (linked: Linked, withStale: boolean) =>
    transaction(linked.pool, async (client) =>
      (await selectFailingProposals(client, linked.batch, null, withStale)).rows
        .map(({ root, id }) => `${root} ${id}`)
        .sort(),
    )

  test('a replaced note fails what relies on it or cites it, and all that rests on those', async (t) => {
    const linked = await linkedProposals(t)
    const { publish } = linked
    const { first, later } = await replacedNote(linked)
    const relies = await publish({ relied: [aNote(first)] })
    const cites = await publish({ cited: [aNote(first)] })
    await publish({ relied: [aNote(later)], cited: [aNote(later)] })
    const middle = await publish({ relied: [aProposal(relies)] })
    const last = await publish({ relied: [aProposal(middle), aProposal(cites)] })
    // The walk goes through a stale proposal, whose own row counts only for itself.
    await linked.markStale(middle)

    const notes = [
      `${relies} ${relies}`,
      `${cites} ${cites}`,
      `${middle} ${relies}`,
      `${last} ${relies}`,
      `${last} ${cites}`,
    ]
    assert.deepEqual(await failures(linked, false), sorted(...notes))
    assert.deepEqual(await failures(linked, true), sorted(...notes, `${middle} ${middle}`))
  })

  test('a cycle ends, and each side fails for the other', async (t) => {
    const linked = await linkedProposals(t)
    const { first } = await replacedNote(linked)
    const looped = randomUUID()
    const noted = await linked.publish({ relied: [aNote(first), aProposal(looped)] })
    await linked.publish({ id: looped, relied: [aProposal(noted)] })

    assert.deepEqual(
      await failures(linked, false),
      sorted(`${noted} ${noted}`, `${looped} ${noted}`),
    )
  })

  test('an identity fails once a set it relies on has moved on or gone', async (t) => {
    const linked = await linkedProposals(t)
    const { publish, pool, batch, lot } = linked
    await setVersion(linked, 2)
    const current = await publish({ relied: [aSet(lot, '2')] })
    const past = await publish({ relied: [aSet(lot, '1')] })
    const gone = await publish({ relied: [aSet(randomUUID(), '2')] })
    // Without a basis, a past set is not this check's to find.
    await publish({ relied: [aSet(lot, '1')] })
    for (const id of [current, past, gone]) {
      await pool.query(
        `INSERT INTO processing_identity_basis(proposal_id,batch_id,lot_id,members,cited) VALUES($1,$2,$3,'{}','[]')`,
        [id, batch, lot],
      )
    }

    assert.deepEqual(await failures(linked, false), sorted(`${past} ${past}`, `${gone} ${gone}`))
  })
})

describe('what names a source', () => {
  test('removed evidence reaches what relies on, cites or marks it', async (t) => {
    const linked = await linkedProposals(t)
    const { publish, batch, ids, lot } = linked
    const [version, observation, note] = [randomUUID(), randomUUID(), randomUUID()]
    const onFile = [
      await publish({ relied: [aFile(version)] }),
      await publish({ cited: [aFile(version)] }),
      await publish({ datasheet: aFile(version) }),
    ]
    const onObservation = [
      await publish({ relied: [anObservation(observation)] }),
      await publish({ marked: [observation] }),
    ]
    const onNote = [
      await publish({ relied: [aNote(note)] }),
      await publish({ cited: [aNote(note)] }),
    ]
    const onSet = await publish({ relied: [aSet(lot, '1')] })
    const stale = await publish({ relied: [aFile(version)] })
    await linked.markStale(stale)
    const removed = (versions: string[], observations: string[], notes: string[], lots: string[]) =>
      ids((client) =>
        selectProposalsCitingEvidence(client, batch, versions, observations, notes, lots),
      )

    assert.deepEqual(await removed([version], [], [], []), sorted(...onFile))
    assert.deepEqual(await removed([], [observation], [], []), sorted(...onObservation))
    assert.deepEqual(await removed([], [], [note], []), sorted(...onNote))
    assert.deepEqual(await removed([], [], [], [lot]), [onSet])
    // An id counts only as the kind it was named as.
    assert.deepEqual(await removed([note], [version], [observation], [version]), [])
  })

  test('an observation leaving its lot reaches what relies on it; a correction, what marks it too', async (t) => {
    const linked = await linkedProposals(t)
    const { publish, batch, lot, ids } = linked
    const [observation, other] = [randomUUID(), randomUUID()]
    const relies = await publish({ relied: [anObservation(observation)] })
    const marks = await publish({ marked: [observation] })
    const elsewhere = await publish({ marked: [other] })
    const stale = await publish({ relied: [anObservation(observation)] })
    await linked.markStale(stale)

    assert.deepEqual(
      await ids((client) => selectProposalsCitingObservation(client, observation, lot)),
      [relies],
    )
    const corrected = (also: string[]) =>
      ids((client) => selectProposalsOnObservations(client, batch, observation, also, false))
    assert.deepEqual(await corrected([]), sorted(relies, marks))
    assert.deepEqual(await corrected([other]), sorted(relies, marks, elsewhere))
  })

  test('a lot’s set is matched at any version, at its current one, or at a past one', async (t) => {
    const linked = await linkedProposals(t, 'examine')
    const { publish, lot, batch, ids } = linked
    await setVersion(linked, 2)
    const past = await publish({ relied: [aSet(lot, '1')] })
    const current = await publish({ relied: [aSet(lot, '2')] })
    const gone = await publish({ relied: [aSet(randomUUID(), '2')] })
    const none = await publish()

    assert.deepEqual(
      await ids((client) => selectProposalsOnObservationSet(client, lot)),
      sorted(past, current),
    )
    assert.deepEqual(await ids((client) => selectStableLotIdentity(client, batch, lot)), [current])
    assert.deepEqual(
      await ids((client) => selectProposalsOnPastSets(client, [past, current, gone, none])),
      sorted(past, gone),
    )
  })

  test('a stale output rests on the observations its set’s lot has now', async (t) => {
    const linked = await linkedProposals(t)
    const { publish, pool, lot, batch, ids } = linked
    const [held, elsewhere] = [randomUUID(), randomUUID()]
    await insertBare(
      pool,
      `INSERT INTO capture_lot_evidence_observation(batch_id,lot_id,evidence_observation_id,revision)
       VALUES($1,$2,$3,1)`,
      [batch, lot, held],
    )
    const stale = await publish({ relied: [aSet(lot, '1')] })
    const current = await publish({ relied: [aSet(lot, '1')] })
    const apart = await publish()
    await linked.markStale(stale)
    await linked.markStale(apart)
    const holding = (observation: string) =>
      ids((client) => selectProposalsOnSetsHolding(client, [stale, current, apart], [observation]))

    assert.deepEqual(await holding(held), [stale])
    assert.deepEqual(await holding(elsewhere), [])
  })
})
