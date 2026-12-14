import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { AgentChild, DEFAULT_LIMITS } from '#/agents/child.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { RawOutputRecorder } from '#/agents/raw-output.ts'

// A line over the frame limit, the failure the plain route produces with a cause
// (child-lifecycle.ts:574), and the raw-output record the real recorder keeps for it: the child
// reports the refused bytes before it fails (child.ts:198–200, raw-output.ts:264–267).
export async function frameLimitFailure() {
  const recorder = new RawOutputRecorder({
    provider: 'claude',
    route: { kind: 'text' },
    secrets: [],
  })
  const child = new AgentChild(
    process.execPath,
    ['-e', `process.stdout.write('y'.repeat(${DEFAULT_LIMITS.frameBytes + 1024}) + '\\n')`],
    tmpdir(),
    { PATH: process.env.PATH },
    new AbortController().signal,
    'lines',
    DEFAULT_LIMITS,
    undefined,
    { tap: recorder, providerIsChild: true },
  )
  let failure: unknown
  try {
    while ((await child.next()) !== undefined) {
      /* read everything */
    }
  } catch (error) {
    failure = error
  } finally {
    await child.close()
  }
  assert.ok(failure instanceof NativeSessionError && failure.code === 'agent_frame_capacity')
  const record = await recorder.finalize(new AbortController().signal, performance.now() + 60_000)
  assert.ok(record && record.stdout.bytes_refused > DEFAULT_LIMITS.frameBytes)
  return { cause: failure, record }
}
