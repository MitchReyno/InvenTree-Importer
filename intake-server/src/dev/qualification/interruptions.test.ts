import { assert, describe, expect, test } from 'vitest'
import { qualificationWorld } from '#test/support/qualification-world.ts'
import type { FrontDoor } from './front-door.ts'
import { crashedFiles, versionHold } from './interruptions.ts'

describe('interruptions', () => {
  const RUNNER = 700

  const program = '/node --import tsx /repo/intake-server/src/execution/worker-main.ts'

  const door = (writes: string[] = []) => {
    const did: string[] = []
    const frontDoor: FrontDoor = {
      run: async (...args) => {
        did.push(args[0]!)
        return args[0] === 'ps' ? 'proxy1' : ''
      },
      open: async () => ({ port: 1, writes, close: async () => void did.push('close') }),
      answering: async () => true,
      say: () => undefined,
    }
    return { did, frontDoor }
  }

  const waiting = [{}, { dispatch_waiting: 'server_version_unsupported', effect_certainty: 'none' }]

  test('a run waits for a supported version with nothing sent, then completes', async (t) => {
    const { tools, wrong } = qualificationWorld(t, { waits: waiting })
    const { did, frontDoor } = door()
    await versionHold(tools, '9', frontDoor)
    assert.deepEqual(wrong(), [])
    assert.deepEqual(did, ['ps', 'stop', 'close', 'start'])
  })

  test('a run that doesn’t wait, or that sends something, is a failure', async (t) => {
    const { tools, wrong } = qualificationWorld(t)
    await versionHold(tools, '9', door(['POST /api/stock/']).frontDoor)
    assert.deepEqual(wrong(), [
      ['failed', 'the run waits, saying the version isn’t supported'],
      ['failed', 'nothing was sent while it waited'],
    ])
  })

  const crash = (world: ReturnType<typeof qualificationWorld>, listed: string) =>
    crashedFiles(world.tools, '9', {
      runnerPid: RUNNER,
      system: { list: async () => listed, kill: () => world.simulated.kill() },
    })

  test('Try again sends what the crash left, one file to each record', async (t) => {
    const world = qualificationWorld(t, { crashAfter: 3 })
    await crash(world, `703 ${RUNNER} ${program}`)
    assert.isTrue(world.simulated.wasKilled())
    assert.deepEqual(world.wrong(), [])
  })

  test('a second copy on the record the crash cut short is a failure', async (t) => {
    const world = qualificationWorld(t, { crashAfter: 3, duplicate: true })
    await crash(world, `703 ${RUNNER} ${program}`)
    assert.strictEqual(world.wrong().length, 1)
    assert.match(world.wrong()[0]![1]!, /^one provenance file a round on stockitem/)
  })

  test('files that were all sent before the crash leave the check not made', async (t) => {
    const world = qualificationWorld(t)
    await crash(world, `703 ${RUNNER} ${program}`)
    assert.isFalse(world.simulated.wasKilled())
    assert.deepEqual(world.wrong(), [['not_checked', 'a round whose files a crash cut short']])
  })

  test('a child that can’t be found is never guessed at', async (t) => {
    const world = qualificationWorld(t, { crashAfter: 3 })
    await expect(crash(world, '')).rejects.toThrow('the provenance files ending never happened')
    assert.isFalse(world.simulated.wasKilled())
  })
})
