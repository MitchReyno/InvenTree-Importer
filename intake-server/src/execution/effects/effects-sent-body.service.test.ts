import { canonical } from '@invimport/contracts/json'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { EXISTING_PART } from '#test/support/effects-run-plan.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { sentCreateBody } from './effects-sent-body.service.ts'
import type { EffectStep } from './effects-step.ts'

useSystemClock()

const SENT = { batch: '9402', status: '50', purchase_price: '1', purchase_price_currency: 'AUD' }
const DETAILS = { ...SENT, notes: 'R&D' }

type Sent = { kind: string; body: Record<string, unknown>; partPk?: string }

/** A settled run, and the body one of its creates was journalled with. */
async function settled(version: 4 | 5 = 4) {
  const { plan, keys } = newRecordsPlan({ version, details: DETAILS })
  const run = await effectsRun(plan)
  await run.apply()
  const steps: EffectStep[] = [...plan.effects, ...plan.operations]
  const intentOf = async (key: string) => {
    const { createIntentId } = await run.state(key)
    return run.tables.executor_supported_intent!.find((row) => row.id === createIntentId)!
  }
  const sent = async (key: string) =>
    sentCreateBody(
      run.pool,
      RUN.runId,
      plan,
      steps.find((step) => step.operationKey === key)!,
      await run.state(key),
    )
  /** Rewrites a journalled request, with a digest that fits it, and answers how to put it back. */
  const rewrite = async (key: string, change: (request: Sent) => unknown) => {
    const intent = await intentOf(key)
    const { request_bytes, request_digest } = intent
    const bytes = Buffer.from(canonical(change(JSON.parse(String(intent.request_bytes)))))
    Object.assign(intent, { request_bytes: bytes, request_digest: sha256(bytes) })
    return () => Object.assign(intent, { request_bytes, request_digest })
  }
  return { ...run, keys, intentOf, sent, rewrite }
}

describe('effects-sent-body.service', () => {
  test('each create’s body is read back as it was sent', async () => {
    for (const version of [4, 5] as const) {
      const { inventory, keys, sent } = await settled(version)
      const kinds = {
        create_location: keys.createLocation,
        create_company: keys.createCompany,
        create_part: keys.createPart,
        parameter: keys.parameter,
        manufacturer: keys.manufacturer,
        supplier: keys.supplier,
        create_stock: keys.newStock,
      }
      for (const [kind, key] of Object.entries(kinds)) {
        const [, , bytes] = inventory.calls.find(
          ([method, named]) => method === 'sendSupported' && named === kind,
        )!
        // The wire gives a condition its number; the journal keeps each value as text.
        const { status, ...body } = JSON.parse(bytes as string)
        const text = status === undefined ? body : { ...body, status: String(status) }
        assert.deepEqual<unknown>(await sent(key), text, kind)
      }
      assert.deepEqual(await sent(keys.file), { model_id: '8101' })
    }
  })

  test('a journalled body that is not the plan’s is refused', async () => {
    const body = (change: object) => (request: Sent) => ({
      ...request,
      body: { ...request.body, ...change },
    })
    const unbound = 'verification_binding_unavailable'
    const { keys, rewrite, sent } = await settled()
    for (const [key, change] of [
      ['createLocation', body({ name: 'Shelf D' })],
      ['createPart', body({ category: '82' })],
      ['parameter', body({ data: '22k' })],
      ['parameter', body({ model_id: EXISTING_PART })],
      ['manufacturer', body({ part: EXISTING_PART })],
      ['supplier', body({ manufacturer_part: '1' })],
      ['newStock', body({ quantity: '3' })],
      ['newStock', body({ location: '43' })],
      ['newStock', body({ part: EXISTING_PART })],
      ['newStock', body({ barcode: 'other' })],
      ['file', (request: Sent) => ({ ...request, partPk: EXISTING_PART })],
      ['createPart', (request: Sent) => ({ ...request, kind: 'parameter' })],
      ['createPart', (request: Sent) => ({ ...request, body: null })],
      ['createPart', (request: Sent) => ({ ...request, body: { name: { nested: 'New Part' } } })],
    ] as const) {
      const restore = await rewrite(keys[key], change)
      await expect(sent(keys[key]), `${key} ${change}`).rejects.toThrow(unbound)
      restore()
      await sent(keys[key])
    }
  })

  test('a `/4` line that sent its key with the create is refused', async () => {
    const { keys, rewrite, sent } = await settled(4)
    await rewrite(keys.newStock, ({ kind, body }) => ({ kind, body: { ...body, barcode: 'key' } }))

    await expect(sent(keys.newStock)).rejects.toThrow('verification_binding_unavailable')
  })

  test('a `/5` line’s details are compared as sealed, with nothing added or left out', async () => {
    const { keys, rewrite, sent } = await settled(5)
    assert.deepInclude(await sent(keys.newStock), SENT)
    for (const change of [{ status: '10' }, { batch: 'other' }, { notes: 'added' }, { tags: [] }]) {
      const restore = await rewrite(keys.newStock, ({ kind, body }) => ({
        kind,
        body: { ...body, ...change },
      }))
      await expect(sent(keys.newStock)).rejects.toThrow('verification_binding_unavailable')
      restore()
    }
    await rewrite(keys.newStock, ({ kind, body: { batch: _batch, ...body } }) => ({ kind, body }))
    await expect(sent(keys.newStock)).rejects.toThrow('verification_binding_unavailable')
  })

  test('a `/5` line’s note is compared as the item and HTML it was sent with', async () => {
    const { keys, rewrite, sent } = await settled(5)
    const note = await sent(keys.newNote)
    assert.strictEqual(note.content, '<p>R&amp;D</p>')
    for (const change of [{ content: 'R&D' }, { model_id: '1' }, { title: 'Other' }]) {
      const restore = await rewrite(keys.newNote, ({ kind, body }) => ({
        kind,
        body: { ...body, ...change },
      }))
      await expect(sent(keys.newNote)).rejects.toThrow('verification_binding_unavailable')
      restore()
    }
  })

  test('a damaged request, or an effect never sent, has no body to compare', async () => {
    const damaged = await settled()
    const intent = await damaged.intentOf(damaged.keys.createPart)
    intent.request_digest = sha256('other')
    await expect(damaged.sent(damaged.keys.createPart)).rejects.toThrow(
      'verification_binding_unavailable',
    )

    const { plan, keys } = newRecordsPlan()
    const { pool, state } = await effectsRun(plan)
    const [step] = plan.effects
    await expect(
      sentCreateBody(pool, RUN.runId, plan, step!, await state(keys.createLocation)),
    ).rejects.toThrow('unattributed_effect_not_verifiable')
  })
})
