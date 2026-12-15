// Entrypoint for one paired session turn. The operator transports opaque TLS bytes over
// stdio into the network-disabled guest. No host socket or host directory enters the container.
import '#/time/install.ts'
import { systemClock } from '#/time/clock.ts'
import { once } from 'node:events'
import { Duplex } from 'node:stream'
import { connect } from 'node:tls'
import { guestMemoryBytes } from './guest-memory.ts'
import { serveGuestTurn } from './turns/guest-turn.ts'
import { pairing } from './pair.ts'
import { startGuestProvider } from './provider-proxy.ts'
import { TURN_POLICY_PATH } from './turns/turn-policy.ts'
import { TURN_CLAIMED_MARKER } from './turns/turn-claimed.ts'
import { laneFromEnvironment, providerRoute } from './lane-binding.ts'
import { rawOutputEvents } from '#/agents/raw-output-events.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import { writeMarker } from '#/events/interface-lines.ts'
import type { EventLog } from '#/events/log.ts'

/** Where the keeper binds its removal records into a probe's guest (`container-specs.mjs`). */
const REMOVAL_RECORDS = '/run/keeper-runs'

async function main(log: EventLog) {
  rawOutputEvents.attach(log)
  const socket = connect({
    ...(await pairing('/run/bench-pair')),
    servername: 'bench-coordinator',
    socket: Duplex.from({ readable: process.stdin, writable: process.stdout }),
  })
  try {
    await once(socket, 'secureConnect')
    const { selected, isolated, proxy } = await startGuestProvider(process.env)
    if (proxy) {
      if (socket.destroyed) {
        proxy.close()
        return
      }
      socket.once('close', () => proxy.close())
    }
    const provider = selected?.provider
    // What the keeper started this guest for and mounted, which its greeting reports.
    const lane = laneFromEnvironment(
      process.env,
      selected ? providerRoute(selected.provider, selected.authentication) : 'none',
    )
    await serveGuestTurn(socket, {
      provider,
      isolated,
      reapProof: isolated && process.env.INTAKE_VM_REAP_PROOF === '1',
      sessionsRoot: '/home/node/sessions',
      reapPath: '/run/reap/turn',
      policyPath: TURN_POLICY_PATH,
      // The relay reads this line to tell a connection the coordinator used from one it didn't.
      onClaimed: () => writeMarker('stderr', TURN_CLAIMED_MARKER),
      memoryBytes: await guestMemoryBytes(),
      lane,
      ...(lane.selector === 'probe' ? { removalRecords: REMOVAL_RECORDS } : {}),
      log,
    })
  } catch (error) {
    socket.destroy()
    throw error
  }
}

runEntrypoint('vm-guest', main, undefined, 'guest_turn_refused', systemClock)
