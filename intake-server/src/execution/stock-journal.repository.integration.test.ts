import { randomUUID } from 'node:crypto'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { sha256 } from '#/digest.ts'
import { requireGateWitnesses } from '#/execution/cutover-bind.service.ts'
import { ExternalGate, reconcileWitnesses } from '#/execution/ownership.service.ts'
import { fifthEffectsFixture } from '#test/support/fourth-effects.ts'

useSystemClock()

describe('stock-journal.repository', () => {
  /** A settled round with one provenance file uploaded: its intent, and the witness left for it. */
  async function uploaded(f: Awaited<ReturnType<typeof fifthEffectsFixture>>) {
    const { runId, plan } = await f.reserve()
    assert.strictEqual((await f.apply(runId)).state, 'settled_complete')
    const { pool } = f.fixture.db
    const [requestId, fileId, intentId] = [randomUUID(), randomUUID(), randomUUID()]
    const bytes = Buffer.from('{}')
    await pool.query(
      'INSERT INTO executor_record_file_request(id,run_id,dispatch_sequence) VALUES($1,$2,1)',
      [requestId, runId],
    )
    await pool.query(
      `INSERT INTO executor_record_file(id,run_id,request_id,record_model,record_pk,outcomes_digest,name,comment,file_bytes,file_digest)
       VALUES($1,$2,$3,'stockitem','1',$4,'provenance-0123abcd-0123456789ab.json','Import provenance',$5,$4)`,
      [fileId, runId, requestId, sha256(bytes), bytes],
    )
    await pool.query(
      `INSERT INTO executor_record_file_intent(id,file_id,run_id,kind,request_bytes,request_digest)
       VALUES($1,$2,$3,'upload',$4,$5)`,
      [intentId, fileId, runId, bytes, sha256(bytes)],
    )
    const digest = await pool.query<{ plan_digest: Buffer }>(
      'SELECT a.plan_digest FROM executor_run r JOIN executor_approval a ON a.id=r.approval_id WHERE r.id=$1',
      [runId],
    )
    const witness = (id: string) =>
      new ExternalGate(f.fixture.gateRoot).witness(
        id,
        digest.rows[0].plan_digest,
        sha256(bytes),
        plan.deploymentId,
      )
    const retained = () =>
      requireGateWitnesses(pool, plan.deploymentId, f.fixture.gateRoot, { inFlight: true })
    return { intentId, witness, retained }
  }

  test('a provenance file’s witness lets the next round write, and an unknown one stops it', async (t) => {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    const { intentId, witness, retained } = await uploaded(f)
    // Binding an earlier gate asks for the witness of every upload that may have been sent.
    await expect(retained()).rejects.toThrow('earlier_gate_witness_missing')
    await witness(intentId)
    await retained()

    const next = await f.reserve({ operations: [f.stock('b')] })
    assert.strictEqual((await f.apply(next.runId)).state, 'settled_complete')

    await witness(randomUUID())
    await expect(reconcileWitnesses(f.fixture.apply.pool, f.fixture.gateRoot)).rejects.toThrow(
      'restore_history_missing',
    )
  })
})
