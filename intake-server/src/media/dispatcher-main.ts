import { decoderSlots } from './local-launcher.ts'
import { retireOwnerDecoders } from './decoder-cleanup.ts'
import { chmod, lstat, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { launchDecoder } from './docker-decoder.ts'
import { createDecoderDispatcher } from './decoder-dispatcher.ts'

const image = process.env.INTAKE_MEDIA_DECODER_IMAGE
if (!image || !/^sha256:[a-f0-9]{64}$/.test(image)) {
  throw new Error('immutable_decoder_image_required')
}
// A deployment's dispatcher owns the fixed endpoint; the local launcher gives each checkout its own.
const owner = process.env.INTAKE_MEDIA_DISPATCH_OWNER ?? 'deployed'
const path = process.env.INTAKE_MEDIA_DISPATCH_SOCKET ?? '/run/decoder/worker.sock'
if (!/^[a-z0-9-]{1,40}$/.test(owner) || !path.startsWith('/') || !path.endsWith('.sock')) {
  throw new Error('invalid_decoder_endpoint')
}
const server = createDecoderDispatcher(
  image,
  decoderSlots(process.env.INTAKE_MEDIA_DECODER_SLOTS),
  (pinned, packet) => launchDecoder(pinned, packet, undefined, owner),
)
// The entrypoint holds flock while inspecting a stale socket and electing its replacement.
const old = await lstat(path).catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') {
    return undefined
  }
  throw error
})
if (old) {
  if (!old.isSocket()) {
    throw new Error('unexpected_decoder_endpoint')
  }
  await retireOwnerDecoders(owner)
  await rm(path)
}
server.listen(path)
await once(server, 'listening')
await chmod(path, 0o600)
process.stdout.write('decoder dispatcher ready\n')

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    void server.drain().catch(() => {
      process.exitCode = 1
    })
  })
}
