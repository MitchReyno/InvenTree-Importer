import type { ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { AgentChild } from '#/agents/child/child.ts'

/**
 * Holds the app's write of the frame carrying `text` in the child's stdin buffer, as a CLI that
 * isn't reading leaves it, until the adapter ends the child's input. `held` runs once the write
 * is under way, so the test can let the turn go on with the write still unsettled.
 */
export function holdItemWrite(t: TestHooks, text: string, held: () => void) {
  const original = AgentChild.prototype.send
  testCleanup(t).after(() => {
    AgentChild.prototype.send = original
  })
  AgentChild.prototype.send = function (this: AgentChild, frame, options) {
    if (!JSON.stringify(frame).includes(text)) {
      return original.call(this, frame, options)
    }
    ;(this as unknown as { child: ChildProcess }).child.stdin!.cork()
    const sending = original.call(this, frame, options)
    held()
    return sending
  }
}

/**
 * Waits for the fake CLI to log `name` without yielding to the event loop, so the app reads and
 * writes nothing meanwhile. For a hook that must hold the turn where it is.
 */
export function loggedBlocking(logFile: string, name: string) {
  const deadline = Date.now() + 10_000
  const pause = new Int32Array(new SharedArrayBuffer(4))
  while (!readFileSync(logFile, 'utf8').includes(`"event":"${name}"`)) {
    if (Date.now() > deadline) {
      throw new Error(`fixture_never_logged_${name}`)
    }
    Atomics.wait(pause, 0, 0, 5)
  }
}
