// A stand-in test process: runs one never-ending controlled decoder child with the deadline given
// as its first argument. The child writes its process ID to the file named by the second argument
// once it is running. This process prints both process groups as one JSON line, so a test can
// kill this process alone.
import '#/time/install.ts'
import { HOST_DECODER_LIMITS, runDecoderChild } from '../support/decoder-child.ts'

const RUNNING_DECODER = [
  "require('node:fs').writeFileSync(process.argv[1], String(process.pid))",
  'setInterval(() => {}, 1000)',
].join('\n')

const deadlineMs = Number(process.argv[2])
const runningMarker = process.argv[3]
await runDecoderChild(
  Buffer.from('{}\n'),
  { ...HOST_DECODER_LIMITS, deadlineMs, program: ['-e', RUNNING_DECODER, runningMarker] },
  {
    onStart: (groups) => {
      process.stdout.write(`${JSON.stringify(groups)}\n`)
    },
  },
)
