// Compares the host test decoder with the decoder container on the same originals. Both routes
// must give a complete decode, renditions and view before their summaries are compared.
import '#/time/install.ts'
import assert from 'node:assert/strict'
import { completeSummary, decodeSummary, decoderSamples } from '../support/decoder-samples.ts'
import { installHostDecoder } from '../support/host-decoder.ts'

const dockerImage = process.env.INTAKE_MEDIA_DECODER_IMAGE
assert.match(dockerImage ?? '', /^sha256:[a-f0-9]{64}$/, 'INTAKE_MEDIA_DECODER_IMAGE is required')
// With no dispatcher socket, each request runs its own decoder container.
delete process.env.INTAKE_MEDIA_DISPATCH_SOCKET

const samples = await decoderSamples()
const results: Record<
  string,
  { docker: unknown; host: unknown; complete: boolean; agree: boolean }
> = {}
for (const [name, original] of Object.entries(samples)) {
  const docker = await decodeSummary(dockerImage!, original)
  const host = await installHostDecoder()
  let summary: Awaited<ReturnType<typeof decodeSummary>>
  try {
    summary = await decodeSummary(host.image, original)
  } finally {
    await host.restore()
  }
  const complete = completeSummary(docker) && completeSummary(summary)
  results[name] = {
    docker,
    host: summary,
    complete,
    agree: complete && JSON.stringify(docker) === JSON.stringify(summary),
  }
}
process.stdout.write(`${JSON.stringify(results, null, 2)}\n`)
if (Object.values(results).some((result) => !result.agree)) {
  process.exitCode = 1
}
