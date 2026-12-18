import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { createHash } from 'node:crypto'
import { canonicalRecord } from '@invimport/contracts/json'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'

useSystemClock()

describe('session-unknown-input', () => {
  test('a turn whose sealed input names a schema version nothing reads is refused, and the attempt is left as it was', async (t) => {
    const own = ownedResources(t)
    const batch = await formedBatch({ after: own })
    const lot = await batch.lot('led 0603 red')
    const research = (await batch.successors(lot.id)).find((row) => row.stage === 'research')
    assert.ok(research)
    const sealed = await batch.fixture.db.pool.query<{ id: string; manifest_bytes: Buffer }>(
      `SELECT i.id, i.manifest_bytes
         FROM processing_attempt a
         JOIN processing_input i ON i.id = a.input_id
        WHERE a.id = $1`,
      [research.attempt_id],
    )
    const input = sealed.rows[0]
    const manifest = JSON.parse(input.manifest_bytes.toString('utf8')) as Record<string, unknown>
    const retiredVersion = Buffer.from(
      canonicalRecord({ ...manifest, schema_version: 'bench-intake-input/3' }),
    )
    // The stored document is immutable; only a privileged fixture can stand in for an old row.
    await batch.fixture.db.pool.query(
      'ALTER TABLE processing_input DISABLE TRIGGER processing_input_immutable',
    )
    await batch.fixture.db.pool.query(
      'UPDATE processing_input SET manifest_bytes = $2, manifest_digest = $3 WHERE id = $1',
      [input.id, retiredVersion, createHash('sha256').update(retiredVersion).digest()],
    )
    await batch.fixture.db.pool.query(
      'ALTER TABLE processing_input ENABLE TRIGGER processing_input_immutable',
    )

    await expect(
      ownedTask(own, (signal) => runSessionTurn(batch.deps, research.attempt_id, signal)),
    ).rejects.toThrow(/^invalid_contract$/)

    const after = await batch.fixture.db.pool.query<{ state: string; session_state: string }>(
      `SELECT a.state, s.session_state
         FROM processing_attempt a
         JOIN agent_session s ON s.attempt_id = a.id
        WHERE a.id = $1`,
      [research.attempt_id],
    )
    assert.deepEqual(after.rows, [{ state: 'queued', session_state: 'queued' }])
    const proposals = await batch.fixture.db.pool.query(
      'SELECT 1 FROM processing_proposal WHERE attempt_id = $1',
      [research.attempt_id],
    )
    assert.strictEqual(proposals.rowCount, 0)

    // A control: the lot's other session, whose input was not touched, still runs.
    const images = (await batch.successors(lot.id)).find((row) => row.stage === 'images')
    assert.ok(images)
    await ownedTask(own, (signal) => runSessionTurn(batch.deps, images.attempt_id, signal))
    const ran = await batch.fixture.db.pool.query<{ session_state: string }>(
      'SELECT session_state FROM agent_session WHERE attempt_id = $1',
      [images.attempt_id],
    )
    assert.notStrictEqual(ran.rows[0].session_state, 'queued')
  })
})
