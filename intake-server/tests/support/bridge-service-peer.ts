// One guest service's connection, in the test process over plain loopback TCP: the bridge's end,
// which a service admits, and the guest's. The coordinator's TLS server and its pairing are left
// out, so a test of them starts the real bridge instead.
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { once } from 'node:events'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import { setImmediate as turn } from 'node:timers/promises'
import type { TLSSocket } from 'node:tls'
import type { BridgePeers } from '#/agents/shared-vm/bridge/peers.ts'
import { Frames } from '#/agents/shared-vm/frames.ts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'
import type { manualClock } from './clocks.ts'

/** The greeting deadline the coordinator arms before it reads a greeting (`coordinator.ts`). */
export const GREETING_TIMEOUT_MS = 60_000

/** What the coordinator calls on each guest service (`coordinator.ts`, the TLS handler). */
interface GuestServicePeers {
  admit(socket: TLSSocket, frames: Frames, greeting: Record<string, unknown>): void
  forget(socket: TLSSocket): void
}

/** Both ends of one loopback connection; the bridge's end stands in for its TLS socket. */
export async function loopbackPair(t: TestHooks) {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const accepted = once(server, 'connection')
  const guest = connect((server.address() as AddressInfo).port, '127.0.0.1')
  const [bridgeEnd] = (await accepted) as [Socket]
  guest.on('error', () => guest.destroy())
  testCleanup(t).after(() => {
    guest.destroy()
    bridgeEnd.destroy()
    server.close()
  })
  return { socket: bridgeEnd as TLSSocket, guest }
}

/**
 * Connects a guest and hands it to `service` as the coordinator's TLS handler does: its peer is
 * counted and its close listener added first, then the error listener, the greeting deadline and
 * `Frames`. `refusal` is what admission threw; as the handler does, that destroys the connection,
 * and this waits for its close. `idleTimeout` is the socket's timeout as admission left it.
 */
export async function connectServicePeer(
  t: TestHooks,
  peers: BridgePeers,
  service: GuestServicePeers,
  greeting: { ready: string; provider: StatusProvider },
) {
  const { socket, guest } = await loopbackPair(t)
  peers.admit(socket, (closed) => service.forget(closed))
  socket.on('error', () => socket.destroy())
  socket.setTimeout(GREETING_TIMEOUT_MS)
  const frames = new Frames(socket)
  let refusal: string | undefined
  try {
    service.admit(socket, frames, greeting)
  } catch (error) {
    refusal = (error as Error).message
  }
  const idleTimeout = socket.timeout
  if (refusal !== undefined) {
    const closed = once(socket, 'close')
    socket.destroy()
    await closed
  }
  return { socket, refusal, idleTimeout, guest: new Frames(guest), guestSocket: guest }
}

/** Closes the guest's end and waits until the bridge's end has closed too. */
export async function closePeer(peer: { socket: TLSSocket; guestSocket: Socket }) {
  const closed = once(peer.socket, 'close')
  peer.guestSocket.destroy()
  await closed
}

/** Moves a manual clock on in small steps until `work` settles, for a wait that ends by time. */
export async function advanceUntilSettled<T>(
  time: ReturnType<typeof manualClock>,
  work: Promise<T>,
): Promise<T> {
  let settled = false
  const finish = () => {
    settled = true
  }
  work.then(finish, finish)
  // Longer than any peer wait, so work that never settles fails here rather than hanging.
  const limitMs = 5_000
  const stepMs = 25
  for (let waited = 0; !settled && waited < limitMs; waited += stepMs) {
    await turn()
    time.advance(stepMs)
  }
  await turn()
  if (!settled) {
    throw new Error('work_did_not_settle')
  }
  return work
}
