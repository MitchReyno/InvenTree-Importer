import { assert, describe, expect, test } from 'vitest'
import { reapDecoder, retireOwnerDecoders } from './decoder-cleanup.ts'

const IDS = ['a'.repeat(64), 'b'.repeat(64)] as const

/** Docker holding `containers`; `fail` decides which commands it does not answer. */
function docker(
  containers: string[],
  fail: (args: string[], call: number) => boolean = () => false,
) {
  const held = new Set(containers)
  const calls: string[][] = []
  const run = async (args: string[]) => {
    calls.push(args)
    if (fail(args, calls.length)) {
      throw new Error('docker_unreachable')
    }
    if (args[0] === 'rm') {
      if (!held.delete(args.at(-1)!)) {
        throw new Error('No such container')
      }
      return args.at(-1)!
    }
    const filter = args.at(-1)!
    const named = [...held].filter(
      (id) => filter.startsWith('label=') || filter === `id=${id}` || filter === `name=^/${id}$`,
    )
    return named.join('\n')
  }
  return { run, held, calls }
}

describe('decoder-cleanup', () => {
  test('a decoder is gone once it is removed, or the engine confirms there is none', async () => {
    const present = docker(['decoder'])
    const absent = docker([])
    const never = async () => assert.fail('retried')
    await reapDecoder('decoder', present.run, never)
    await reapDecoder('decoder', absent.run, never)

    assert.strictEqual(present.held.size, 0)
    assert.deepEqual(present.calls, [['rm', '--force', 'decoder']])
    assert.lengthOf(absent.calls, 2)
  })

  test('an engine that does not answer, or still holds it, is asked again', async () => {
    // The first remove and its check are lost, then the second remove fails with it still there.
    const engine = docker(
      ['decoder'],
      (args, call) => call <= 2 || (call === 3 && args[0] === 'rm'),
    )
    let retries = 0
    await reapDecoder('decoder', engine.run, async () => {
      retries += 1
    })

    assert.strictEqual(retries, 2)
    assert.strictEqual(engine.held.size, 0)
  })

  test("an old owner's decoders are found by its label and all removed", async () => {
    const engine = docker([...IDS])
    await retireOwnerDecoders('owner', engine.run)

    assert.include(engine.calls[0]!, 'label=bench.intake.decoder-owner=owner')
    assert.strictEqual(engine.held.size, 0)
  })

  test('one already gone is fine; one still there after a failed removal is not', async () => {
    const gone = docker([...IDS])
    const vanishing = async (args: string[]) => {
      const answer = await gone.run(args)
      if (args.at(-1)!.startsWith('label=')) {
        gone.held.delete(IDS[0])
      }
      return answer
    }
    await retireOwnerDecoders('owner', vanishing)
    assert.strictEqual(gone.held.size, 0)

    const stuck = docker([IDS[0]], (args) => args[0] === 'rm')
    await expect(retireOwnerDecoders('owner', stuck.run)).rejects.toThrow(
      'decoder_owner_cleanup_unconfirmed',
    )
  })

  test('anything but a full container ID is never passed to a removal', async () => {
    const engine = docker(['--all'])

    await expect(retireOwnerDecoders('owner', engine.run)).rejects.toThrow(
      'invalid_decoder_container_id',
    )
    assert.lengthOf(engine.calls, 1)
  })
})
