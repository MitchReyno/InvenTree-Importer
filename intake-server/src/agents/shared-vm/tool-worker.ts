// Only the guest tool container runs this entrypoint. It has no pairing or journal mount.
import { openToolWorker, runToolWorker } from './worker-turn.ts'

await runToolWorker(await openToolWorker())
