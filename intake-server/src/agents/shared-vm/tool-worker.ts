// Only the guest tool container runs this entrypoint. It has no pairing or journal mount.
import { createServer } from 'node:net'
import { evidenceDelivery } from './stage-evidence.ts'
import { providerProxy } from './provider-proxy.ts'
import { runToolWorker } from './worker-turn.ts'
import { TOOL_WORKER_SOCKET } from './tool-client.ts'
import { rawOutputEvents } from '#/agents/raw-output-events.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import type { EventLog } from '#/events/log.ts'

async function main(log: EventLog) {
  rawOutputEvents.attach(log)
  const provider = process.env.INTAKE_VM_CODEX_SUBSCRIPTION === '1' ? 'codex' : 'claude'
  const delivery = evidenceDelivery(process.env.INTAKE_VM_EVIDENCE_DELIVERY)
  const proxy = await providerProxy(provider)
  const server = createServer()
  server.listen(TOOL_WORKER_SOCKET)
  await runToolWorker({ provider, delivery, server, proxy, sessionsRoot: '/home/node/sessions' })
}

runEntrypoint('vm-tool-worker', main)
