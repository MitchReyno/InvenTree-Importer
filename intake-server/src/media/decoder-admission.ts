import type { Clock } from '#/time/clock.ts'
import { reserveLocalDecoder } from './local-launcher.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import {
  DecoderDispatcherBusyError,
  reserveDispatcher,
  type DecoderWork,
} from './dispatcher-client.ts'

const active = new AsyncLocalStorage<{
  image: string
  run: (packet: Buffer) => Promise<Buffer>
}>()

/** Admits a complete worker action before it claims a row. Closing an unused offer leaves the row eligible. */
export async function withDecoderAdmission<T>(
  image: string,
  kind: DecoderWork,
  busy: T,
  action: () => Promise<T>,
  clock: Pick<Clock, 'now'>,
) {
  const socketPath = process.env.INTAKE_MEDIA_DISPATCH_SOCKET
  const offer = socketPath
    ? await reserveDispatcher(socketPath, image, kind)
    : await reserveLocalDecoder(image, kind, undefined, clock)
  if (!offer) {
    return busy
  }
  try {
    return await active.run({ image, run: offer.run }, action)
  } finally {
    offer.release()
  }
}

/**
 * Runs one decode under a slot from the host's shared local owner, as the media worker's own
 * decodes do, so both count against one limit. Waits up to `busyWaitMs` for a slot, then
 * refuses as busy; the caller never launches a decoder itself.
 */
export async function withWaitingAdmission<T>(
  image: string,
  kind: DecoderWork,
  busyWaitMs: number,
  action: () => Promise<T>,
  reserve: typeof reserveLocalDecoder = reserveLocalDecoder,
  clock: Pick<Clock, 'now'>,
) {
  const deadline = clock.now() + busyWaitMs
  for (;;) {
    // TODO(#508): a reservation can run past the deadline; pass it the remaining budget.
    const offer = await reserve(image, kind, undefined, clock)
    // An offer that arrives after the wait has run out is given back unused.
    if (offer && clock.now() > deadline) {
      offer.release()
      throw new DecoderDispatcherBusyError()
    }
    if (offer) {
      try {
        return await active.run({ image, run: offer.run }, action)
      } finally {
        offer.release()
      }
    }
    if (clock.now() >= deadline) {
      throw new DecoderDispatcherBusyError()
    }
    await delay(Math.min(250, Math.max(0, deadline - clock.now())))
  }
}

/** Only the job's pinned image can consume its admission. */
export function reservedLauncher(image: string) {
  const held = active.getStore()
  if (held && image !== held.image) {
    throw new Error('decoder_reservation_image_mismatch')
  }
  return held?.run
}
