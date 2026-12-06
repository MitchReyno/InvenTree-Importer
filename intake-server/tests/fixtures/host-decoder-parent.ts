// A stand-in test process: runs one never-ending controlled decoder child with the deadline given
// as its argument and prints the child's process group ID, so a test can kill this process alone.
import { HOST_DECODER_LIMITS, runDecoderChild } from '../support/decoder-child.ts'

const deadlineMs = Number(process.argv[2])
await runDecoderChild(
  Buffer.from('{}\n'),
  { ...HOST_DECODER_LIMITS, deadlineMs, program: ['-e', 'setInterval(() => {}, 1000)'] },
  (group) => {
    process.stdout.write(`${group}\n`)
  },
)
