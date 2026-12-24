import { createHash } from 'node:crypto'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { groupedLots, sessionPrincipal } from '#test/support/session-principals.ts'
import { processRedactor } from '#/redaction/secrets.ts'
import {
  capabilityDigest,
  isCapabilityShaped,
  issueSessionCapability,
  principalForLot,
  resolveSessionCapability,
} from './capability.service.ts'

describe('session capabilities', () => {
  const ATTEMPT = '40000000-0000-4000-8000-000000000001'

  /** A pool whose issue statement changes this many sessions. */
  const issuing = (rows: number) =>
    fakePool([{ match: 'update "agent_session"', reply: () => Array(rows).fill([ATTEMPT]) }])

  test('a new capability is random, stored only as its digest and hidden from logs', async () => {
    const { pool, queries } = issuing(1)
    const client = await pool.connect()
    const [first, second] = [
      await issueSessionCapability(client, ATTEMPT),
      await issueSessionCapability(client, ATTEMPT),
    ]
    assert.isTrue(isCapabilityShaped(first))
    assert.notStrictEqual(first, second)
    const stored = createHash('sha256').update(first).digest()
    assert.deepEqual(capabilityDigest(first), stored)
    const sent = queries[0].values
    assert.isTrue(sent.some((value) => Buffer.isBuffer(value) && value.equals(stored)))
    assert.notInclude(sent, first)
    const logged = (value: string) => processRedactor().redact(`got ${value}`)
    assert.notInclude(logged(first), first)
    const neverIssued = 'a'.repeat(43)
    assert.include(logged(neverIssued), neverIssued)
  })

  test('a session that isn’t running gets none', async () => {
    const { pool } = issuing(0)
    const client = await pool.connect()
    const refused = await issueSessionCapability(client, ATTEMPT).catch((error: Error) => error)
    assert.propertyVal(refused, 'message', 'session_not_running')
  })

  test('a value that can’t be a capability is never looked up', async () => {
    const minted = 'a'.repeat(43)
    assert.isTrue(isCapabilityShaped(minted))
    for (const value of ['', 'a'.repeat(42), 'a'.repeat(44), `${'a'.repeat(42)}=`, `${minted}\n`]) {
      assert.isFalse(isCapabilityShaped(value), JSON.stringify(value))
      const { pool, queries } = fakePool([])
      assert.isUndefined(await resolveSessionCapability(pool, value))
      assert.isEmpty(queries)
    }
  })

  /** What a capability resolves to when this many sessions, changed so, hold it. */
  async function resolved(change: { profileId?: string; lineageId?: string } = {}, holders = 1) {
    const held = { ...sessionPrincipal(), ...change }
    // In the order `selectCapabilitySession` selects them.
    const row = [
      held.attemptId,
      held.lineageId,
      held.jobId,
      held.batchId,
      held.subjectId,
      held.stage,
      held.profileId,
      held.commandId,
      held.inputId,
      held.inputBytes,
      held.inputDigest,
    ]
    const { pool, unknown } = fakePool([
      { match: 'from "agent_session"', reply: () => Array(holders).fill(row) },
      { match: 'processing_lot_group', reply: () => [] },
    ])
    const found = await resolveSessionCapability(pool, 'a'.repeat(43))
    assert.isEmpty(unknown)

    return { found, held }
  }

  test('a capability names its one running session, with the input it was sealed', async () => {
    const { found, held } = await resolved()
    assert.deepEqual(found, held)
  })

  test('a capability nobody holds, or not a session’s own, resolves to nothing', async () => {
    assert.isUndefined((await resolved({}, 0)).found)
    assert.isUndefined((await resolved({}, 2)).found)
    assert.isUndefined((await resolved({ profileId: 'retired-profile/1' })).found)
    assert.isUndefined((await resolved({ lineageId: ATTEMPT })).found)
  })

  test('a session of one lot acts as itself, whichever lot is named', () => {
    const single = sessionPrincipal()
    assert.strictEqual(principalForLot(single, single.subjectId), single)
    assert.strictEqual(principalForLot(single, 'another lot'), single)
  })

  test('a group’s session acts as one lot with that lot’s own job and input', () => {
    const { group, peer } = groupedLots()
    const scoped = principalForLot(group, peer.subjectId)!
    assert.include(scoped, {
      attemptId: group.attemptId,
      lineageId: peer.jobId,
      jobId: peer.jobId,
      subjectId: peer.subjectId,
      inputId: peer.inputId,
      lotScoped: true,
    })
    assert.strictEqual(scoped.manifest, peer.manifest)
    assert.notProperty(group, 'lotScoped')
  })

  test('a group can’t act as a lot it doesn’t hold', () => {
    const { group } = groupedLots()
    for (const lot of ['40000000-0000-4000-8000-000000000002', null, undefined]) {
      assert.isUndefined(principalForLot(group, lot))
    }
  })
})
