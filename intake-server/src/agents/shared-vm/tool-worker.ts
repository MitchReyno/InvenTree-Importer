// Only the guest tool container runs this entrypoint. It has no pairing or journal mount.
import '#/time/install.ts'
import { systemClock } from '#/time/clock.ts'
import { openToolWorker, runToolWorker } from './turns/worker-turn.ts'
import { rawOutputEvents } from '#/agents/raw-output-events.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import type { EventLog } from '#/events/log.ts'

async function main(log: EventLog) {
  rawOutputEvents.attach(log)
  await runToolWorker(await openToolWorker())
}

runEntrypoint('vm-tool-worker', main, undefined, undefined, systemClock)
