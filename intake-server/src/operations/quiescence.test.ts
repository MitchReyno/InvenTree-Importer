import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, describe, expect, test } from 'vitest'
import { requireDisabledGate } from './quiescence.ts'

const activation = {
  enabled: false,
  deploymentId: '11111111-1111-4111-8111-111111111111',
  epoch: '22222222-2222-4222-8222-222222222222',
  targetId: '33333333-3333-4333-8333-333333333333',
  contextId: '44444444-4444-4444-8444-444444444444',
  origin: 'http://127.0.0.1:8000',
  continuity: 'kept',
  build: 'bench-effects/4',
  capability: 'owned-fake-effects/4',
}
const WITNESS = '55555555-5555-4555-8555-555555555555.json'

describe('quiescence', () => {
  let gate: string

  beforeEach(() => {
    gate = realpathSync(mkdtempSync(join(tmpdir(), 'quiescence-')))
    mkdirSync(join(gate, 'witnesses'), { mode: 0o700 })
    activate(activation)
  })

  afterEach(() => rmSync(gate, { recursive: true, force: true }))

  function activate(value: unknown) {
    writeFileSync(join(gate, 'activation.json'), JSON.stringify(value), { mode: 0o600 })
  }

  test('a disabled gate gives its witnesses in order and a digest of its binding', async () => {
    const earlier = WITNESS.replace('5', '0')
    writeFileSync(join(gate, 'witnesses', WITNESS), '')
    writeFileSync(join(gate, 'witnesses', earlier), '')
    const result = await requireDisabledGate(gate)
    // The binding's fields in canonical key order, without `enabled`.
    const binding =
      '{"build":"bench-effects/4","capability":"owned-fake-effects/4",' +
      '"contextId":"44444444-4444-4444-8444-444444444444","continuity":"kept",' +
      '"deploymentId":"11111111-1111-4111-8111-111111111111",' +
      '"epoch":"22222222-2222-4222-8222-222222222222","origin":"http://127.0.0.1:8000",' +
      '"targetId":"33333333-3333-4333-8333-333333333333"}'

    assert.deepEqual(result.witnesses, [earlier, WITNESS])
    assert.strictEqual(result.bindingSha256, createHash('sha256').update(binding).digest('hex'))
  })

  test('only an explicit false counts as disabled', async () => {
    for (const value of [
      { ...activation, enabled: true },
      { ...activation, enabled: 0 },
      { ...activation, enabled: undefined },
      [],
      null,
      'disabled',
    ]) {
      activate(value)
      await expect(requireDisabledGate(gate), JSON.stringify(value)).rejects.toThrow(
        'externally_disabled_apply_required',
      )
    }
  })

  test('an activation missing any part of its binding is invalid', async () => {
    for (const change of [
      { deploymentId: 'x' },
      { epoch: undefined },
      { targetId: 3 },
      { contextId: '' },
      { origin: ' ' },
      { continuity: undefined },
      { build: 'b'.repeat(257) },
      { capability: null },
    ]) {
      activate({ ...activation, ...change })
      await expect(requireDisabledGate(gate), JSON.stringify(change)).rejects.toThrow(
        'invalid_external_activation',
      )
    }
  })

  test('a writer that has not been reaped is refused, whatever it left', async () => {
    writeFileSync(join(gate, 'writer'), '')

    await expect(requireDisabledGate(gate)).rejects.toThrow('physical_writer_not_reaped')
  })

  test('anything among the witnesses that is not one is refused', async () => {
    writeFileSync(join(gate, 'witnesses', `${WITNESS}.tmp`), '')

    await expect(requireDisabledGate(gate)).rejects.toThrow('external_witness_corrupt')
  })
})
