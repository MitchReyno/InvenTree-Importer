// A paired guest for process tests, run by a stand-in `limactl` in place of the turn keeper's `bench-turn launch`. It
// speaks the turn protocol over stdio like `guest-main.ts`, reports its claim as the real guest
// does and the VM memory FAKE_GUEST_MEMORY_MIB, takes FAKE_GUEST_ADMIT_MS to admit its provider,
// holds each turn for FAKE_GUEST_HOLD_MS and logs when it launches, starts, is admitted and ends.
// It greets with the lane its launch arguments name, as the keeper resolves it with a default
// version always held.
import '#/time/install.ts'
import { access, appendFile } from 'node:fs/promises'
import { once } from 'node:events'
import { join } from 'node:path'
import { Duplex } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { connect } from 'node:tls'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { TURN_CLAIMED_MARKER } from '#/agents/shared-vm/turns/turn-claimed.ts'

const pair = process.env.FAKE_GUEST_PAIR!
const log = process.env.FAKE_GUEST_LOG!
const holdMs = Number(process.env.FAKE_GUEST_HOLD_MS ?? '0')
const admitMs = Number(process.env.FAKE_GUEST_ADMIT_MS ?? '0')
const holdRelease = process.env.FAKE_GUEST_HOLD_RELEASE
const admitRelease = process.env.FAKE_GUEST_ADMIT_RELEASE
const memoryMib = process.env.FAKE_GUEST_MEMORY_MIB

// `bench-turn launch <run> <route> <kind> <delivery> <directory> <image> <selector>`, as
// `relay.mjs` (`guestArgs`) sends it.
const [, , runId, route, , , , , selector] = process.argv.slice(2)
const mountsNothing = selector === 'probe' || route === 'none'
const lane = {
  selector,
  route,
  version_id: mountsNothing ? null : selector === 'default' ? 'f'.repeat(32) : selector,
  run_id: runId,
  credential_missing: false,
}

async function record(line: string) {
  await appendFile(join(log, 'turns.log'), `${line} ${Date.now()}\n`)
}

/** Waits for an explicit barrier file when configured, or falls back to a fixed delay. */
async function waitBarrier(
  releasePath: string | undefined,
  fallbackMs: number,
  signal: AbortSignal,
) {
  if (releasePath) {
    while (!signal.aborted) {
      try {
        await access(releasePath)
        return
      } catch {
        await delay(25, undefined, { signal }).catch(() => undefined)
      }
    }
    return
  }
  if (fallbackMs > 0) {
    await delay(fallbackMs, undefined, { signal }).catch(() => undefined)
  }
}

await record(`launch ${process.pid}`)
const socket = connect({
  ...(await pairing(pair)),
  servername: 'bench-coordinator',
  socket: Duplex.from({ readable: process.stdin, writable: process.stdout }),
})
await once(socket, 'secureConnect')
const closed = new AbortController()
// One promise for the whole run, so a close during a barrier is not waited for again at the end.
const socketClosed = once(socket, 'close').then(
  () => closed.abort(),
  () => closed.abort(),
)
const frames = new Frames(socket)
await frames.send({
  ready: protocol,
  reapProof: true,
  terminalProbe: true,
  builtinTools: true,
  evidenceFiles: true,
  evidenceRelease: 1,
  turnPolicy: true,
  claudeSubscription: true,
  codexSubscription: false,
  providerStatus: true,
  modelCatalog: true,
  lane,
  ...(memoryMib ? { memoryBytes: Number(memoryMib) * 1024 * 1024 } : {}),
})
const packet = await frames.read()
process.stderr.write(TURN_CLAIMED_MARKER + '\n')
if ('inspectTerminal' in packet) {
  await frames.send({ terminalOutcome: 'worker_removed' })
} else {
  const identity = packet.attemptId as string
  await record(`start ${identity}`)
  // The directory the real guest runs the turn in is named by this lineage.
  await record(`lineage ${identity} ${String(packet.lineage)}`)
  await waitBarrier(admitRelease, admitMs, closed.signal)
  if (!closed.signal.aborted) {
    await record(`admitted ${identity}`)
    await frames.send({
      provider: { providerSessionId: 'fake-' + identity, actualModel: 'haiku' },
    })
    await frames.read()
    await waitBarrier(holdRelease, holdMs, closed.signal)
    if (!closed.signal.aborted) {
      await record(`end ${identity}`)
      await frames.send({ done: true })
    }
  }
}
socket.end()
await socketClosed
