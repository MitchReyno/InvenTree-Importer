// Only the guest tool container runs this entrypoint. It has no pairing or journal mount.
import { createServer } from 'node:net'
import { evidenceDelivery } from './stage-evidence.ts'
import { startGuestProvider } from './provider-proxy.ts'
import { runToolWorker } from './worker-turn.ts'

const delivery = evidenceDelivery(process.env.INTAKE_VM_EVIDENCE_DELIVERY)
const { selected, proxy } = await startGuestProvider(process.env)
if (!selected || !proxy) {
  throw new Error('invalid_lane')
}
const { provider, authentication } = selected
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
