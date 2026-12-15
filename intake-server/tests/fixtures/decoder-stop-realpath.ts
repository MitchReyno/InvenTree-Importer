/**
 * Preload for the development decoder's stop-path tests: `realpath`, the first effect of
 * `readDevState`, rejects with the value `DECODER_STOP_FIXTURE` names. Each error has fixed
 * fields and a fixed stack, and the `string` kind is a thrown string, so a test can expect the
 * decoder's exact standard error bytes without depending on Node's own frames.
 */
import { promises } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

function fixedError(error: Error, fields: Record<string, unknown>, frames: string[]) {
  Object.assign(error, fields)
  error.stack = [`${error.name}: fixture`, ...frames.map((frame) => `    at ${frame}`)].join('\n')
  return error
}

function withMessage(error: Error, message: unknown) {
  Object.defineProperty(error, 'message', { value: message })
  return error
}

const FIXTURES: Record<string, () => unknown> = {
  code: () =>
    fixedError(new Error('socket hang up'), { code: 'ECONNRESET' }, ['reserve (pool.ts:1:1)']),
  errcode: () =>
    fixedError(new Error('database disk image is malformed'), { errcode: 11 }, [
      'step (owner.ts:2:2)',
    ]),
  name: () => fixedError(new TypeError('decoder_state_invalid'), {}, ['parse (state.ts:3:3)']),
  stack: () =>
    fixedError(new Error('state read failed'), { code: 'E_FIXTURE_STATE' }, [
      'readState (fixture-state.ts:10:3)',
      'loadDecoder (fixture-decoder.ts:20:5)',
      'startDecoder (fixture-main.ts:30:7)',
    ]),
  controls: () =>
    fixedError(new Error('a\u0001b\u0007c\bd\ne\rf\u001bg\u007fh\u0085i\u009bj'), {}, [
      'read (controls.ts:4:4)',
    ]),
  string: () => 'decoder_interrupted',
  malformed: () =>
    fixedError(withMessage(new Error(), 42), { code: 7 }, ['read (malformed.ts:5:5)']),
}

const fixture = FIXTURES[process.env.DECODER_STOP_FIXTURE ?? '']
if (!fixture) {
  throw new Error('decoder_stop_fixture_unknown')
}
const rejection = fixture

function rejectRealpath(): Promise<never> {
  return Promise.reject(rejection())
}

promises.realpath = rejectRealpath as typeof promises.realpath
syncBuiltinESMExports()
