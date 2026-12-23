import type { TLSSocket } from 'node:tls'
import type { DefaultFact } from '#/agents/shared-vm/credentials/credential-versions.ts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'

/**
 * Allocates a request's order when it is sent, before replies can cross; the returned function
 * records the default the guest answered with.
 */
export type BeginObservation = (
  provider: StatusProvider,
  method: 'subscription' | 'api_key',
) => (fact: DefaultFact) => Promise<void>

/** Every TLS connection the bridge has admitted, whichever service or turn pool it joins. */
export class BridgePeers {
  private readonly connected = new Set<TLSSocket>()

  get size() {
    return this.connected.size
  }

  /**
   * Keeps the connection until it closes. `forget` drops it from its service or turn pool. Call
   * this before adding any other close listener, so none runs while a pool still lists the socket.
   */
  admit(socket: TLSSocket, forget: (socket: TLSSocket) => void) {
    this.connected.add(socket)
    socket.once('close', () => {
      this.connected.delete(socket)
      forget(socket)
    })
  }

  /** Only an admitted peer proves reachability. Relay offers precede pairing. */
  vmReachable() {
    return this.connected.size > 0
  }
}
