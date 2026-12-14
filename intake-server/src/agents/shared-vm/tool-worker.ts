// Only the guest tool container runs this entrypoint. It has no pairing or journal mount.
import { createServer } from 'node:net'
import { evidenceDelivery } from './stage-evidence.ts'
import { providerProxy } from './provider-proxy.ts'
import { runToolWorker } from './worker-turn.ts'

import { guestProvider } from './lane-binding.ts'
const selected = guestProvider(process.env)
if (!selected) {
  throw new Error('invalid_lane')
}
const { provider, authentication } = selected
const delivery = evidenceDelivery(process.env.INTAKE_VM_EVIDENCE_DELIVERY)
const proxy = await providerProxy(provider)
const server = createServer()
server.listen('/run/turn/worker.sock')
await runToolWorker({
  provider,
  authentication,
  delivery,
  server,
  proxy,
  sessionsRoot: '/home/node/sessions',
})
