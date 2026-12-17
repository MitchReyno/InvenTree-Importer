import { assert } from '@invimport/test-kit/assert'
import { describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TURN_CLAIMED_MARKER } from './turns/turn-claimed.ts'

describe('guest-main', () => {
  test('a guest that cannot start writes one refusal record that keeps its cause', async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'guest-main-'))
    testCleanup(t).after(() => rm(home, { recursive: true, force: true }))
    // Outside a VM the pairing files at /run/bench-pair are missing, so the guest refuses.
    const guest = spawn(
      process.execPath,
      ['--import', 'tsx', 'src/agents/shared-vm/guest-main.ts'],
      {
        env: { PATH: process.env.PATH, HOME: home },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    )
    guest.stdin.end()
    let stdout = ''
    let stderr = ''
    guest.stdout.on('data', (bytes: Buffer) => (stdout += bytes.toString()))
    guest.stderr.on('data', (bytes: Buffer) => (stderr += bytes.toString()))
    const [code] = (await once(guest, 'exit')) as [number | null]

    assert.strictEqual(code, 1, stderr)
    assert.strictEqual(stdout, '')
    const lines = stderr.split('\n').filter(Boolean)
    assert.strictEqual(lines.length, 1, stderr)
    assert.strictEqual(stderr.includes(TURN_CLAIMED_MARKER), false)
    const record = JSON.parse(lines[0]) as Record<string, unknown> & {
      error: { cause?: { code?: string } }
    }
    assert.strictEqual(typeof record.time, 'string')
    assert.strictEqual(record.level, 'error')
    assert.strictEqual(record.role, 'vm-guest')
    assert.strictEqual(record.event, 'guest_turn_refused')
    assert.strictEqual(record.error.cause?.code, 'ENOENT')
  })
})
