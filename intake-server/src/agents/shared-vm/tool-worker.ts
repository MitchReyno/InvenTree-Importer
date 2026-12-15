// Only the guest tool container runs this entrypoint. It has no pairing or journal mount.
import '#/time/install.ts'
import { openToolWorker, runToolWorker } from './turns/worker-turn.ts'
import { rawOutputEvents } from '#/agents/raw-output-events.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import type { EventLog } from '#/events/log.ts'

async function main(_log: EventLog) {
  rawOutputEvents.enable()
  await runToolWorker(await openToolWorker())
}

runEntrypoint('vm-tool-worker', main)
