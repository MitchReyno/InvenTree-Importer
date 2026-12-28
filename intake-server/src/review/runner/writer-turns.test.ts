import { assert, describe, test } from 'vitest'
import { writerTurns } from './writer-turns.ts'

/** Work that runs until it is ended, and says when it was told to stop. */
function held() {
  let resolve = () => {}
  const promise = new Promise<void>((ended) => {
    resolve = ended
  })
  let told = false
  return {
    end: () => resolve(),
    told: () => told,
    work: (stop: AbortSignal) => {
      stop.addEventListener('abort', () => {
        told = true
      })
      return promise
    },
  }
}

describe('writer-turns', () => {
  test('a dispatch tells files to stop, and starts only once they have', async () => {
    const turns = writerTurns()
    const files = held()
    const done: string[] = []
    void turns.files(files.work)!.then(() => done.push('files'))

    const dispatch = turns.dispatch(async () => done.push('dispatch'))
    await Promise.resolve()
    assert.isTrue(files.told())
    assert.deepEqual(done, [])

    files.end()
    await dispatch
    assert.deepEqual(done, ['files', 'dispatch'])
  })

  test('files wait for a dispatch, and for other files', async () => {
    const turns = writerTurns()
    const { end, work } = held()
    const dispatch = turns.dispatch(() => work(new AbortController().signal))
    assert.isNull(turns.files(async () => undefined))
    end()
    await dispatch

    const files = held()
    const first = turns.files(files.work)
    assert.isNotNull(first)
    assert.isNull(turns.files(async () => undefined))
    files.end()
    await first
    assert.strictEqual(await turns.files(async () => 'sent'), 'sent')
  })

  test('files that fail, or a dispatch that does, give the turn back', async () => {
    const turns = writerTurns()
    const refused = async () => {
      throw new Error('refused')
    }
    const failed = turns.files(refused)!.catch(() => 'failed')
    assert.strictEqual(await turns.dispatch(async () => 'ran'), 'ran')
    assert.strictEqual(await failed, 'failed')

    await turns.dispatch(refused).catch(() => undefined)
    assert.isNotNull(turns.files(async () => undefined))
  })
})
