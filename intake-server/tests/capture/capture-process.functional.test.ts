import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { HISTORY_HEADER } from '@invimport/contracts'
import { captureProcess } from '#test/support/capture-process.ts'
import { clientLevel } from '#test/support/client-level.ts'

useSystemClock()

describe('capture-process', () => {
  test('actual capture web process restart retains two same-Part lots and rotates command token', async () => {
    const reservation = createServer()
    reservation.listen(0, '127.0.0.1')
    await once(reservation, 'listening')
    const address = reservation.address()
    assert.ok(address && typeof address !== 'string')
    const port = address.port
    reservation.close()
    await once(reservation, 'close')
    const h = await captureProcess(port)
    try {
      let bootstrap = await h.start()
      let token = bootstrap.csrf_token
      const post = async (path: string, input: unknown) => {
        const response = await fetch(h.origin + '/api/v1' + path, {
          method: 'POST',
          headers: {
            origin: h.origin,
            ...clientLevel,
            [HISTORY_HEADER]: bootstrap.history_id,
            'x-intake-csrf': token,
            'idempotency-key': randomUUID(),
            'content-type': 'application/json',
          },
          body: JSON.stringify(input),
        })
        assert.ok(response.ok, String(response.status))
        return response.json()
      }
      let b = await post('/batches', {
        title: 'Process retained packets',
        note: 'Two physical packets',
      })
      const batchId = b.id
      const edit = async (change: unknown) => {
        b = await post(`/batches/${batchId}/edits`, { expected_revision: b.revision, change })
      }
      await edit({ kind: 'add_part', label: 'Shared Part' })
      const partId = b.parts[0].id
      for (const label of ['A', 'B']) {
        await edit({ kind: 'add_lot', label, note: label, part_subject_id: partId })
      }
      const observation = await post(`/batches/${batchId}/observations`, {
        model: 'part',
        pk: '93',
      })
      await edit({
        kind: 'part',
        id: partId,
        choice: {
          mode: 'set',
          value: {
            observation_id: observation.id,
            model: 'part',
            pk: '93',
            target_context_id: h.identity.context,
          },
        },
      })
      const before = structuredClone(b)
      const oldToken = token
      await h.stop()
      bootstrap = await h.start()
      token = bootstrap.csrf_token
      assert.notStrictEqual(token, oldToken)
      const saved = await (await fetch(h.origin + '/api/v1/batches/' + batchId)).json()
      assert.deepEqual(saved, before)
      assert.strictEqual(saved.lots.length, 2)
      assert.notStrictEqual(saved.lots[0].contribution_key, saved.lots[1].contribution_key)
      const captureReads = h.requests.filter(
        ({ method, path }) => method !== 'GET' || !['/api/', '/api/part/?limit=1'].includes(path),
      )
      assert.deepEqual(captureReads, [{ method: 'GET', path: '/api/part/93/' }])
      const denied = await fetch(h.origin + '/api/v1/batches/' + batchId + '/edits', {
        method: 'POST',
        headers: {
          origin: h.origin,
          ...clientLevel,
          [HISTORY_HEADER]: bootstrap.history_id,
          'x-intake-csrf': oldToken,
          'idempotency-key': randomUUID(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          expected_revision: b.revision,
          change: { kind: 'batch', title: 'stale token' },
        }),
      })
      assert.strictEqual(denied.status, 403)
    } finally {
      await h.dispose()
    }
  })

  test('a capture-only web process reads the drain fence and only the earlier build refuses a fenced actor', async () => {
    const reservation = createServer()
    reservation.listen(0, '127.0.0.1')
    await once(reservation, 'listening')
    const address = reservation.address()
    assert.ok(address && typeof address !== 'string')
    const port = address.port
    reservation.close()
    await once(reservation, 'close')
    // The role has only the foundation and Capture grants (`captureProcess`).
    const h = await captureProcess(port)
    try {
      await h.start()
      await h.stop()
      // As a drain start's API or worker sets it (`enterDrain`); nothing clears it.
      await h.db.pool.query(
        "INSERT INTO agent_vm_drain_fence(actor_id,set_by) VALUES($1,'worker')",
        [h.identity.actor],
      )
      await h.start()
      await h.stop()
      await expect(h.start('before-drain')).rejects.toThrow(/vm_agent_drain_fence_unsupported/)
      assert.notMatch(h.logs(), /permission denied for table agent_vm_drain_fence/)
    } finally {
      await h.dispose()
    }
  })
})
