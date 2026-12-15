// A stand-in test process whose host decoder launch never settles, even when aborted. It sends one
// request, starts `restore()` without waiting for it and prints the dispatcher's socket. A restore
// that closed the dispatcher first leaves nothing to keep this process alive, so it exits.
import '#/time/install.ts'
import { request } from 'node:http'
import { installHostDecoder } from '../support/host-decoder.ts'

let launched: () => void = () => undefined
const started = new Promise<void>((resolve) => {
  launched = resolve
})
const installed = await installHostDecoder(() => {
  launched()
  return new Promise<Buffer>(() => undefined)
})
const sent = request({
  socketPath: installed.socket,
  path: '/decode',
  method: 'POST',
  agent: false,
  headers: { 'content-length': 3, 'x-decoder-image': installed.image },
})
sent.once('error', () => undefined)
sent.once('response', (response) => response.resume())
sent.end('{}\n')
await started
installed.restore().catch(() => undefined)
process.stdout.write(`${installed.socket}\n`)
