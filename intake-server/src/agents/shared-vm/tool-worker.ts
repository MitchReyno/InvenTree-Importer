// Only the guest tool container runs this entrypoint. It has no pairing or journal mount.
import '#/time/install.ts'
import { openToolWorker, runToolWorker } from './turns/worker-turn.ts'
import { rawOutputEvents } from '#/agents/raw-output-events.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'

async function main() {
  rawOutputEvents.enable()
  await runToolWorker(await openToolWorker())
}

runEntrypoint('vm-tool-worker', main)
