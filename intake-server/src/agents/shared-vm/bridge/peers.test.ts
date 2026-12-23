import { assert, describe, test } from 'vitest'
import type { TLSSocket } from 'node:tls'
import { closePeer, loopbackPair } from '#test/support/bridge-service-peer.ts'
import { BridgePeers } from './peers.ts'

describe('peers', () => {
  test('the VM is reachable while any admitted connection is open', async (t) => {
    const peers = new BridgePeers()
    assert.strictEqual(peers.vmReachable(), false)
    const first = await loopbackPair(t)
    const second = await loopbackPair(t)
    peers.admit(first.socket, () => {})
    peers.admit(second.socket, () => {})
    assert.strictEqual(peers.size, 2)

    await closePeer({ socket: first.socket, guestSocket: first.guest })
    assert.strictEqual(peers.size, 1)
    assert.strictEqual(peers.vmReachable(), true)

    await closePeer({ socket: second.socket, guestSocket: second.guest })
    assert.strictEqual(peers.size, 0)
    assert.strictEqual(peers.vmReachable(), false)
  })

  test('one listener forgets a closed connection, before any added later', async (t) => {
    const peers = new BridgePeers()
    const { socket, guest } = await loopbackPair(t)
    const before = socket.listenerCount('close')
    const events: string[] = []
    const forgotten: TLSSocket[] = []
    peers.admit(socket, (closed) => {
      forgotten.push(closed)
      events.push(`forgotten, ${peers.size} connected`)
    })
    assert.strictEqual(socket.listenerCount('close'), before + 1)
    socket.once('close', () => events.push('later listener'))

    await closePeer({ socket, guestSocket: guest })

    assert.deepEqual(events, ['forgotten, 0 connected', 'later listener'])
    assert.lengthOf(forgotten, 1)
    assert.strictEqual(forgotten[0], socket)
  })
})
