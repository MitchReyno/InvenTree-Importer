/**
 * Preload for the development decoder's stop-path test: `realpath`, the first effect of
 * `readDevState`, throws an error with a fixed multi-frame stack, so the test can expect the
 * decoder's whole JSON event, stack included, without depending on Node's own frames.
 */
import { promises } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

const FIXTURE_STACK = [
  'Error: state read failed',
  '    at readState (fixture-state.ts:10:3)',
  '    at loadDecoder (fixture-decoder.ts:20:5)',
  '    at startDecoder (fixture-main.ts:30:7)',
].join('\n')

function rejectRealpath(): Promise<never> {
  const error = Object.assign(new Error('state read failed'), { code: 'E_FIXTURE_STATE' })
  error.stack = FIXTURE_STACK
  return Promise.reject(error)
}

promises.realpath = rejectRealpath as typeof promises.realpath
syncBuiltinESMExports()
