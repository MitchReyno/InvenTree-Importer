import { assert, describe, expect, test } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { reservedLauncher, withWaitingAdmission } from './decoder-admission.ts'
import type { reserveLocalDecoder } from './local-launcher.ts'

type Reserve = typeof reserveLocalDecoder

/** A slot that echoes what it is asked to decode and counts its releases. */
function slot() {
  const state = { released: 0 }
  const offer = {
    run: async (packet: Buffer) => packet,
    release: () => {
      state.released += 1
    },
  }
  return { state, offer: offer as unknown as NonNullable<Awaited<ReturnType<Reserve>>> }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

describe('decoder-admission', () => {
  test('an action runs under its slot, which is released however it ends', async (t) => {
    useClock(t, manualClock().clock)
    const { state, offer } = slot()
    const reserve: Reserve = async () => offer
    const decoded = await withWaitingAdmission(
      'image',
      'decode',
      0,
      () => reservedLauncher('image')!(Buffer.from('packet')),
      reserve,
    )
    const failure = new Error('decode')

    assert.strictEqual(decoded.toString(), 'packet')
    assert.strictEqual(state.released, 1)
    await expect(
      withWaitingAdmission('image', 'decode', 0, () => Promise.reject(failure), reserve),
    ).rejects.toBe(failure)
    assert.strictEqual(state.released, 2)
  })

  test('a slot serves only the image it was reserved for, and only inside its action', async (t) => {
    useClock(t, manualClock().clock)
    const { offer } = slot()

    await expect(
      withWaitingAdmission(
        'image',
        'decode',
        0,
        async () => reservedLauncher('other'),
        async () => offer,
      ),
    ).rejects.toThrow('decoder_reservation_image_mismatch')
    assert.isUndefined(reservedLauncher('image'))
  })

  test('a busy owner is asked again until a slot comes', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { state, offer } = slot()
    let asked = 0
    const waiting = withWaitingAdmission(
      'image',
      'decode',
      1000,
      async () => 'done',
      async () => (++asked < 3 ? null : offer),
    )
    for (let step = 0; step < 2; step += 1) {
      await settle()
      manual.advance(250)
    }

    assert.strictEqual(await waiting, 'done')
    assert.deepEqual([asked, state.released], [3, 1])
  })

  test('past its wait it is refused as busy, and a slot that comes too late is given back', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { state, offer } = slot()
    const busy = expect.objectContaining({ code: 'decoder_dispatch_busy' })
    const run = (wait: number, reserve: Reserve) =>
      withWaitingAdmission('image', 'decode', wait, async () => assert.fail('ran'), reserve)

    await expect(run(0, async () => null)).rejects.toEqual(busy)
    await expect(
      run(100, async () => {
        manual.advance(101)
        return offer
      }),
    ).rejects.toEqual(busy)
    assert.strictEqual(state.released, 1)
  })
})
