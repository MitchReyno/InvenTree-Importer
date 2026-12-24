import { randomUUID } from 'node:crypto'
import { canonicalRecord } from '@invimport/contracts/json'
import { testCleanup } from '@invimport/test-kit'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { transaction } from '#/db/database.ts'
import { sha256 } from '#/digest.ts'
import { listIntent } from '#/review/match/match-gate.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fourthEffectsFixture } from '#test/support/fourth-effects.ts'
import { manualFixture } from '#test/support/manual.ts'
import { startedDispatch } from '#test/support/manual-dispatch.ts'
import { selectPreparationReads, selectTakenRecords } from './lost-creates.repository.ts'

useSystemClock()

describe('lost-creates.repository', () => {
  test('reads what a run’s own preparation found, as each role that asks for it', async (t) => {
    const fixture = await manualFixture()
    testCleanup(t).after(() => fixture.dispose())
    const { runId } = await startedDispatch(fixture)
    const own = (
      await fixture.db.pool.query(
        `SELECT p.batch_id, p.prepare_command_id, l.lot_id
         FROM executor_run r JOIN executor_approval a ON a.id=r.approval_id
         JOIN manual_preparation p ON p.id=a.preparation_id
         JOIN manual_preparation_lot l ON l.preparation_id=p.id WHERE r.id=$1`,
        [runId],
      )
    ).rows[0]
    const page = { limit: 100, offset: 0 }
    const intent = Buffer.from(
      canonicalRecord(listIntent({ kind: 'list_stock', part: '29', ...page })),
    )
    const keep = async (sequence: number, outcome: string, receipt: Record<string, unknown>) => {
      const id = randomUUID()
      const bytes = Buffer.from(canonicalRecord({ outcome, ...receipt }))
      await fixture.db.pool.query(
        `INSERT INTO manual_list_read_intent
           (id,batch_id,prepare_command_id,lot_id,sequence,intent_bytes,intent_digest)
         VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [id, own.batch_id, own.prepare_command_id, own.lot_id, sequence, intent, sha256(intent)],
      )
      await fixture.db.pool.query(
        `INSERT INTO manual_list_read_result(intent_id,outcome,receipt_bytes,receipt_digest)
         VALUES($1,$2,$3,$4)`,
        [id, outcome, bytes, sha256(bytes)],
      )
      return bytes
    }
    const found = await keep(1, 'found', { count: 1, pks: ['7300'] })
    await keep(2, 'unavailable', { reason: 'timeout' })

    for (const { pool } of [fixture.api, fixture.runner, fixture.apply]) {
      const { rows } = await selectPreparationReads(pool, runId)
      assert.deepEqual(
        rows.map((row) => [row.intent_bytes, row.receipt_bytes]),
        [[intent, found]],
      )
      assert.isEmpty((await selectPreparationReads(pool, randomUUID())).rows)
    }
  })

  describe('a run on the owned fake', () => {
    async function stockRun(t: TestContext) {
      const f = await fourthEffectsFixture()
      testCleanup(t).after(() => f.dispose())
      const { runId, plan } = await f.reserve({ operations: [f.stock('a'), f.stock('b')] })
      return { f, runId, plan, own: f.capture.a.id, other: f.capture.b.id }
    }

    test('a record is taken by another effect of its kinds, never by the effect that asks', async (t) => {
      const { f, runId, plan, own, other } = await stockRun(t)
      await f.apply(runId)
      const made = async (key: string) =>
        (await f.states(runId)).find((state) => state.operationKey === key)!.remotePks[0]!
      const [mine, theirs] = [await made(own), await made(other)]
      const taken = async (operationKey: string, kinds: string[], targetId = plan.targetId) => {
        const scope = { targetId, runId, operationKey, kinds }
        const { rows } = await selectTakenRecords(f.fixture.apply.pool, scope, [mine, theirs, '1'])
        return rows.map((row) => row.pk)
      }

      assert.deepEqual(await taken(own, ['create_stock']), [theirs])
      assert.deepEqual(await taken(other, ['create_stock']), [mine])
      assert.isEmpty(await taken(own, ['create_part']))
      assert.isEmpty(await taken(own, ['create_stock'], randomUUID()))
    })

    test('a recovery holds exactly what its answer names', async (t) => {
      const { f, runId, own } = await stockRun(t)
      const insert = (kind: string, remotePk: string | null, ruledOut: string[] | null) =>
        transaction(f.fixture.db.pool, (client) =>
          client.query(
            `INSERT INTO executor_supported_recovery
               (id,run_id,operation_key,actor_id,cancel_version,kind,remote_pk,ruled_out_pks)
             VALUES($1,$2,$3,$4,0,$5,$6,$7)`,
            [randomUUID(), runId, own, f.fixture.identity.actor, kind, remotePk, ruledOut],
          ),
        )

      await insert('name_record', '7101', null)
      await insert('keep_as_found', '7101', null)
      await insert('settle_not_made', null, [])
      await insert('settle_not_made', null, ['7101', '7102'])
      await insert('verify_effect', null, null)
      for (const [kind, remotePk, ruledOut] of [
        ['name_record', null, null],
        ['name_record', '0', null],
        ['name_record', '7101', ['7101']],
        ['settle_not_made', '7101', []],
        ['settle_not_made', null, null],
        ['settle_not_made', null, ['x']],
        ['verify_effect', '7101', null],
        ['resume_effect', null, []],
        ['send_again', null, null],
      ] as const) {
        await expect(insert(kind, remotePk, ruledOut && [...ruledOut])).rejects.toThrow(
          /check constraint/,
        )
      }
    })
  })
})
