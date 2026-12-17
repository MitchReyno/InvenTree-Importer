import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe, vi } from 'vitest'
import { ShutdownStarted, startupOwner } from '#test/support/startup-owner.ts'

describe('startup-owner', () => {
  /** The fixture's acquisition deadline, advanced on a fake clock. */
  const DEADLINE_MS = 15_000

  function recorder() {
    const released: string[] = []
    const release = (name: string) => async () => {
      released.push(name)
    }
    return { released, release }
  }

  test('shutdown releases everything in reverse order of acquisition', async () => {
    const owner = startupOwner()
    const { released, release } = recorder()
    await owner.acquire(async () => {
      owner.own(release('database'))
      owner.own(release('web'))
    })
    await owner.acquire(async () => owner.own(release('runner')))
    assert.deepEqual(await owner.shutdown(100), [])
    assert.deepEqual(released, ['runner', 'web', 'database'])
  })

  test('a signal mid-acquisition waits for it, keeps what it registers late and stops it', async () => {
    const owner = startupOwner()
    const { released, release } = recorder()
    let finish!: () => void
    const held = new Promise<void>((resolve) => {
      finish = resolve
    })
    const acquiring = owner.acquire(async () => {
      owner.own(release('database'))
      await held
      owner.own(release('web'))
      owner.own(release('never'))
    })
    const stopping = owner.shutdown(1_000)
    await owner.stopRequested
    assert.strictEqual(owner.stopping, true)
    finish()
    await expect(acquiring).rejects.toThrow(ShutdownStarted)
    assert.deepEqual(await stopping, [])
    assert.deepEqual(released, ['web', 'database'])
    await expect(owner.acquire(async () => 'late')).rejects.toThrow(ShutdownStarted)
  })

  test('an acquisition unsettled at the deadline is a problem, and the rest is still released', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const owner = startupOwner()
    const { released, release } = recorder()
    void owner.acquire(async () => {
      owner.own(release('database'))
      await new Promise(() => {})
    })
    const stopping = owner.shutdown(DEADLINE_MS)
    vi.advanceTimersByTime(DEADLINE_MS)
    const problems = await stopping
    assert.deepEqual(
      problems.map((problem) => (problem as Error).message),
      ['fixture_acquisition_unsettled'],
    )
    assert.deepEqual(released, ['database'])
  })

  test('a registration after the deadline and drain is released at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const owner = startupOwner()
    const { released, release } = recorder()
    let finish!: () => void
    const held = new Promise<void>((resolve) => {
      finish = resolve
    })
    const late = owner.acquire(async () => {
      await held
      owner.own(release('clone'))
    })
    const stopping = owner.shutdown(DEADLINE_MS)
    vi.advanceTimersByTime(DEADLINE_MS)
    const problems = await stopping
    assert.deepEqual(
      problems.map((problem) => (problem as Error).message),
      ['fixture_acquisition_unsettled'],
    )
    assert.deepEqual(released, [])
    finish()
    await expect(late).rejects.toThrow(ShutdownStarted)
    assert.deepEqual(released, ['clone'])
  })

  test('a failed release keeps every resource acquired before it', async () => {
    const owner = startupOwner()
    const { released, release } = recorder()
    await owner.acquire(async () => {
      owner.own(release('database'))
      owner.own(async () => {
        throw new Error('child_not_reaped')
      })
      owner.own(release('media'))
    })
    const problems = (await owner.shutdown(100)) as Error[]
    assert.deepEqual(
      problems.map((problem) => problem.message),
      ['fixture_release_failed: 1 earlier resources kept'],
    )
    assert.strictEqual((problems[0]!.cause as Error).message, 'child_not_reaped')
    assert.deepEqual(released, ['media'])
  })

  test('a release registered while the drain runs is still released', async () => {
    const owner = startupOwner()
    const { released, release } = recorder()
    await owner.acquire(async () => {
      owner.own(release('database'))
      owner.own(async () => {
        released.push('consumer')
        assert.throws(() => owner.own(release('late')), ShutdownStarted)
      })
    })
    assert.deepEqual(await owner.shutdown(100), [])
    assert.deepEqual(released, ['consumer', 'late', 'database'])
  })
})
