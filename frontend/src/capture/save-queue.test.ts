import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import { SaveQueue, type LaneSpec } from './save-queue'

type Sent = { lane: string; payload: string; revision: string; key: string }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

let sent: Sent[]
let replies: ReturnType<typeof deferred<{ revision: string }>>[]
let acks: string[]

function lane(name: string): LaneSpec<string, { revision: string }> {
  return {
    send(payload, revision, key) {
      sent.push({ lane: name, payload, revision, key })
      const reply = deferred<{ revision: string }>()
      replies.push(reply)
      return reply.promise
    },
    revisionOf: (result) => result.revision,
    onAcknowledged: (_result, payload) => acks.push(`${name}:${payload}`),
  }
}

function queue() {
  const value = new SaveQueue({ revision: '1', debounceMs: 500 })
  value.register('settings', lane('settings'))
  value.register('instructions', lane('instructions'))
  return value
}

const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  sent = []
  replies = []
  acks = []
})
afterEach(() => vi.useRealTimers())

test('valid edits wait for the idle debounce and blur flushes immediately', async () => {
  const q = queue()
  q.update('settings', 'b')
  await vi.advanceTimersByTimeAsync(499)
  expect(sent).toEqual([])
  expect(q.state().lanes.settings).toBe('pending')
  await vi.advanceTimersByTimeAsync(1)
  expect(sent).toEqual([expect.objectContaining({ payload: 'b', revision: '1' })])
  q.update('instructions', 'x')
  q.flush('instructions')
  await settle()
  expect(sent).toHaveLength(1)
  replies[0].resolve({ revision: '2' })
  await settle()
  expect(sent[1]).toMatchObject({ lane: 'instructions', payload: 'x', revision: '2' })
})

test('an invalid draft is never sent and newer valid input replaces it', async () => {
  const q = queue()
  q.invalid('settings')
  q.flush('settings')
  await vi.advanceTimersByTimeAsync(1000)
  expect(sent).toEqual([])
  expect(q.state().lanes.settings).toBe('invalid')
  expect(q.state().dirty).toBe(true)
  q.update('settings', 'c', { immediate: true })
  await settle()
  expect(sent.map((item) => item.payload)).toEqual(['c'])
})

test('newer input during an in-flight save stays unsaved until a later serialized request', async () => {
  const q = queue()
  q.update('settings', 'b', { immediate: true })
  await settle()
  q.update('settings', 'c', { immediate: true })
  await settle()
  expect(sent).toHaveLength(1)
  replies[0].resolve({ revision: '2' })
  await settle()
  expect(acks).toEqual(['settings:b'])
  expect(q.state().lanes.settings).not.toBe('saved')
  expect(sent[1]).toMatchObject({ payload: 'c', revision: '2' })
  expect(sent[1].key).not.toBe(sent[0].key)
  replies[1].resolve({ revision: '3' })
  await settle()
  expect(q.state()).toMatchObject({ revision: '3', dirty: false, lanes: { settings: 'saved' } })
})

/** A queue whose owner says, once a save is confirmed, what has changed since. */
function restating(after: string | null) {
  const q = new SaveQueue({ revision: '1', debounceMs: 500 })
  q.register('settings', {
    ...lane('settings'),
    onAcknowledged: () => q.restate('settings', after),
  })
  return q
}

test('a save put back while it is on its way is followed by what now differs', async () => {
  const q = restating('a')
  q.update('settings', 'b', { immediate: true })
  q.update('settings', null)
  expect(q.state()).toMatchObject({ dirty: true, lanes: { settings: 'saving' } })
  replies[0].resolve({ revision: '2' })
  await settle()
  expect(sent).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(500)
  expect(sent[1]).toMatchObject({ payload: 'a', revision: '2' })
})

test('restating waiting input keeps when it goes, and input made valid goes at once', async () => {
  const q = queue()
  q.update('settings', 'b')
  q.restate('settings', 'c')
  await vi.advanceTimersByTimeAsync(499)
  expect(sent).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(sent.map((item) => item.payload)).toEqual(['c'])
  replies[0].resolve({ revision: '2' })
  await settle()
  q.invalid('settings')
  q.restate('settings', 'd')
  expect(sent.map((item) => item.payload)).toEqual(['c', 'd'])
})

test('nothing left to send is clean, and a conflict over it ends', async () => {
  const q = queue()
  q.update('settings', 'b')
  q.update('settings', null)
  expect(q.state()).toMatchObject({ dirty: false, lanes: { settings: 'saved' } })

  q.update('settings', 'b', { immediate: true })
  replies[0].reject(new IntakeRequestError(412, 'revision_conflict'))
  await settle()
  q.invalid('settings')
  expect(q.state().blocked).toBe('conflict')
  q.update('settings', null)
  expect(q.state()).toMatchObject({ blocked: null, failure: null, dirty: false })
})

test('a save refused as out of date after it was put back leaves nothing to choose', async () => {
  const q = queue()
  q.update('settings', 'b', { immediate: true })
  q.update('settings', null)
  replies[0].reject(new IntakeRequestError(412, 'revision_conflict'))
  await settle()
  expect(q.state()).toMatchObject({ blocked: null, dirty: false })
})

test('trying again after lost access sends what a save put back meanwhile left to send', async () => {
  const q = restating('a')
  q.register('instructions', lane('instructions'))
  q.update('settings', 'b', { immediate: true })
  q.update('settings', null)
  q.update('instructions', 'x')
  q.setAccess(false)
  q.setAccess(true)
  q.tryAgain()
  replies[0].resolve({ revision: '2' })
  await settle()
  expect(sent[1]).toMatchObject({ payload: 'a', revision: '2' })
})

test('the owner can see what a lane waits to send and whether it awaits an answer', async () => {
  const q = queue()
  q.update('settings', 'b', { immediate: true })
  q.update('settings', 'c')
  expect(q.waiting('settings')).toBe('c')
  expect(q.waiting('instructions')).toBeNull()
  expect(q.awaitsAnswer('settings')).toBe(true)
  expect(q.awaitsAnswer('instructions')).toBe(false)
  replies[0].reject(new TypeError('network'))
  await settle()
  expect(q.awaitsAnswer('settings')).toBe(true)
  q.retry()
  replies[1].resolve({ revision: '2' })
  await settle()
  expect(q.awaitsAnswer('settings')).toBe(false)
})

test('an uncertain acknowledgement freezes the exact request and stops new commands', async () => {
  const q = queue()
  q.update('settings', 'b', { immediate: true })
  await settle()
  replies[0].reject(new TypeError('network'))
  await settle()
  expect(q.state()).toMatchObject({ blocked: 'unconfirmed', dirty: true })
  q.update('instructions', 'x', { immediate: true })
  q.update('settings', 'c', { immediate: true })
  await settle()
  expect(sent).toHaveLength(1)
  q.retry()
  await settle()
  expect(sent[1]).toEqual({ ...sent[0] })
  replies[1].resolve({ revision: '2' })
  await settle()
  expect(acks).toEqual(['settings:b'])
  expect(sent[2]).toMatchObject({ payload: 'c', revision: '2' })
})

test('a revision conflict keeps drafts and sends nothing until an explicit rebase', async () => {
  const q = queue()
  q.update('settings', 'b', { immediate: true })
  await settle()
  replies[0].reject(new IntakeRequestError(412, 'revision_conflict'))
  await settle()
  expect(q.state()).toMatchObject({ blocked: 'conflict', dirty: true })
  q.update('settings', 'c', { immediate: true })
  await settle()
  expect(sent).toHaveLength(1)
  q.rebase('5')
  await settle()
  expect(sent[1]).toMatchObject({ payload: 'c', revision: '5' })
})

test('a definite rejection is not retried until the input changes', async () => {
  const q = queue()
  q.update('settings', 'b', { immediate: true })
  await settle()
  replies[0].reject(new IntakeRequestError(400, 'invalid_reference'))
  await settle()
  expect(q.state().lanes.settings).toBe('rejected')
  await vi.advanceTimersByTimeAsync(5000)
  expect(sent).toHaveLength(1)
  q.update('settings', 'c', { immediate: true })
  await settle()
  expect(sent[1].payload).toBe('c')
})

test('disconnected queues keep drafts, report them and resume only when reconnected', async () => {
  const q = queue()
  q.setConnected(false)
  q.update('settings', 'b', { immediate: true })
  await settle()
  expect(sent).toEqual([])
  expect(q.state()).toMatchObject({ connected: false, dirty: true })
  q.setConnected(true)
  await settle()
  expect(sent.map((item) => item.payload)).toEqual(['b'])
})

test('reset takes the newer revision and drops local drafts', async () => {
  const q = queue()
  q.update('settings', 'b')
  q.reset('7')
  await vi.advanceTimersByTimeAsync(1000)
  expect(sent).toEqual([])
  expect(q.state()).toMatchObject({ revision: '7', dirty: false, blocked: null })
})

test('listeners hear every state change', async () => {
  const q = queue()
  const listener = vi.fn()
  const stop = q.subscribe(listener)
  q.update('settings', 'b', { immediate: true })
  await settle()
  expect(listener).toHaveBeenCalled()
  stop()
  listener.mockClear()
  replies[0].resolve({ revision: '2' })
  await settle()
  expect(listener).not.toHaveBeenCalled()
})

test('suspension holds every lane and resumes each ready draft afterwards', async () => {
  const q = queue()
  q.update('settings', 'b', { immediate: true })
  await settle()
  q.update('instructions', 'x', { immediate: true })
  q.suspend()
  replies[0].resolve({ revision: '2' })
  q.update('settings', 'c')
  await vi.advanceTimersByTimeAsync(2000)
  expect(sent.map((item) => item.payload)).toEqual(['b'])
  expect(q.state().dirty).toBe(true)
  q.resume()
  await settle()
  expect(sent.map((item) => item.payload)).toEqual(['b', 'c'])
  replies[1].resolve({ revision: '3' })
  await settle()
  expect(sent[2]).toMatchObject({ lane: 'instructions', payload: 'x', revision: '3' })
})

test('a disposed queue never dispatches, even when reconnected or retried', async () => {
  const q = queue()
  q.setConnected(false)
  q.update('settings', 'b', { immediate: true })
  q.dispose()
  q.setConnected(true)
  q.retry()
  q.update('instructions', 'x', { immediate: true })
  await vi.advanceTimersByTimeAsync(2000)
  expect(sent).toEqual([])
})

test('a send still preparing can tell that its queue was disposed or reset', async () => {
  for (const end of ['dispose', 'reset'] as const) {
    const q = new SaveQueue({ revision: '1' })

    let wanted = () => false

    const send: LaneSpec<string, never>['send'] = (_payload, _revision, _key, stillWanted) => {
      wanted = stillWanted
      return new Promise(() => undefined)
    }

    q.register('logo', { send, revisionOf: (_result, revision) => revision })
    q.update('logo', 'file', { immediate: true })
    expect(wanted()).toBe(true)
    if (end === 'dispose') {
      q.dispose()
    } else {
      q.reset('2')
    }
    expect(wanted()).toBe(false)
  }
})

test('a refused one-shot draft can be discarded so it no longer holds the queue dirty', async () => {
  const q = queue()
  q.update('settings', 'b', { immediate: true })
  await settle()
  replies[0].reject(new IntakeRequestError(415, 'unsupported_media'))
  await settle()
  expect(q.state()).toMatchObject({ dirty: true, lanes: { settings: 'rejected' } })
  q.discard('settings')
  expect(q.state()).toMatchObject({ dirty: false, lanes: { settings: 'saved' } })
})

test('an exact retry waits for the connection', async () => {
  const q = queue()
  q.update('settings', 'b', { immediate: true })
  await settle()
  replies[0].reject(new TypeError('network'))
  await settle()
  q.setConnected(false)
  q.retry()
  await settle()
  expect(sent).toHaveLength(1)
  q.setConnected(true)
  q.retry()
  await settle()
  expect(sent).toHaveLength(2)
})

test('onRejected hears a definite rejection once', async () => {
  const q = new SaveQueue({ revision: '1', debounceMs: 500 })
  const onRejected = vi.fn()
  q.register('logo', { ...lane('logo'), onRejected })
  q.update('logo', 'two', { immediate: true })
  await settle()
  replies[0].reject(new IntakeRequestError(415, 'unsupported_media'))
  await settle()
  expect(onRejected).toHaveBeenCalledOnce()
  expect(onRejected).toHaveBeenCalledWith('two', { kind: 'rejected', code: 'unsupported_media' })
  await vi.advanceTimersByTimeAsync(5000)
  expect(onRejected).toHaveBeenCalledOnce()
})

test('onConflict hears a save refused over a newer batch, and no other refusal', async () => {
  const q = new SaveQueue({ revision: '1', debounceMs: 500 })
  const onConflict = vi.fn()
  q.register('settings', { ...lane('settings'), onConflict })
  q.update('settings', 'one', { immediate: true })
  await settle()
  replies[0].reject(new IntakeRequestError(422, 'title_required'))
  await settle()
  expect(onConflict).not.toHaveBeenCalled()
  q.update('settings', 'two', { immediate: true })
  await settle()
  replies[1].reject(new IntakeRequestError(412, 'setting_changed'))
  await settle()
  expect(onConflict).toHaveBeenCalledOnce()
})

test('onRejected is not called for an uncertain outcome', async () => {
  const q = new SaveQueue({ revision: '1', debounceMs: 500 })
  const onRejected = vi.fn()
  q.register('logo', { ...lane('logo'), onRejected })
  q.update('logo', 'one', { immediate: true })
  await settle()
  replies[0].reject(new Error('lost'))
  await settle()
  expect(q.state().blocked).toBe('unconfirmed')
  expect(onRejected).not.toHaveBeenCalled()
})

test.each([
  [401, 'sign_in_required'],
  [403, 'access_unverified'],
  [403, 'access_denied'],
  [503, 'setup_required'],
])(
  'a save refused with %i %s waits for the operator, then goes with their latest edit',
  async (status, code) => {
    const value = queue()
    value.update('settings', 'b', { immediate: true })
    replies[0].reject(new IntakeRequestError(status, code))
    await settle()
    expect(value.state()).toMatchObject({ blocked: 'no_access', lanes: { settings: 'pending' } })

    value.setConnected(false)
    value.setConnected(true)
    value.update('settings', 'c')
    await vi.advanceTimersByTimeAsync(5000)
    expect(sent).toHaveLength(1)

    value.tryAgain()
    expect(sent.map(({ payload }) => payload)).toEqual(['b', 'c'])
    replies[1].resolve({ revision: '2' })
    await settle()
    expect(value.state()).toMatchObject({ blocked: null, dirty: false })
  },
)

test('losing access holds a draft not yet sent, which can still be discarded', async () => {
  const value = queue()
  value.setAccess(false)
  expect(value.state()).toMatchObject({ blocked: null, dirty: false })
  value.setAccess(true)
  value.update('settings', 'b')
  value.setAccess(false)
  value.setAccess(true)
  await vi.advanceTimersByTimeAsync(5000)
  expect(sent).toHaveLength(0)
  expect(value.state().blocked).toBe('no_access')
  expect(value.canDiscardLocally()).toBe(true)
  expect(value.discardDrafts()).toBe(true)
  expect(value.state()).toMatchObject({ blocked: null, dirty: false })
})

test('a draft typed without access is not sent by itself once it returns', async () => {
  const value = queue()
  value.setAccess(false)
  value.setConnected(false)
  value.update('settings', 'b', { immediate: true })
  value.tryAgain()
  value.setAccess(true)
  value.setConnected(true)
  await vi.advanceTimersByTimeAsync(5000)
  expect(sent).toHaveLength(0)
  value.tryAgain()
  expect(sent.map(({ payload }) => payload)).toEqual(['b'])
})

test('undoing a held draft leaves nothing to save, and the next edit saves by itself', async () => {
  const value = queue()
  value.setAccess(false)
  value.update('settings', 'b')
  value.setAccess(true)
  value.update('settings', null)
  expect(value.state()).toMatchObject({ blocked: null, dirty: false })
  value.update('settings', 'c', { immediate: true })
  expect(sent.map(({ payload }) => payload)).toEqual(['c'])
})

test('a lane is not told its payload was rejected when it was refused for access', async () => {
  const value = queue()
  const onRejected = vi.fn()
  value.register('logo', { ...lane('logo'), onRejected })
  value.update('logo', 'picked', { immediate: true })
  replies[0].reject(new IntakeRequestError(401, 'sign_in_required'))
  await settle()
  expect(onRejected).not.toHaveBeenCalled()
  value.tryAgain()
  expect(sent.map(({ payload }) => payload)).toEqual(['picked', 'picked'])
})

test('an unconfirmed save whose retry is refused for access is still only retried exactly', async () => {
  const value = queue()
  value.update('settings', 'b', { immediate: true })
  replies[0].reject(new TypeError('offline'))
  await settle()
  value.retry()
  replies[1].reject(new IntakeRequestError(401, 'sign_in_required'))
  await settle()
  expect(value.state().blocked).toBe('unconfirmed')
  value.tryAgain()
  expect(sent).toHaveLength(2)
  value.retry()
  expect(sent[2]).toEqual(sent[0])
})

test('an unconfirmed save whose retry is refused before the server looked for it stays unconfirmed', async () => {
  const value = queue()
  const onRejected = vi.fn()
  value.register('logo', { ...lane('logo'), onRejected })
  value.update('logo', 'picked', { immediate: true })
  replies[0].reject(new TypeError('offline'))
  await settle()
  value.retry()
  replies[1].reject(new IntakeRequestError(400, 'invalid_request'))
  await settle()
  expect(value.state().blocked).toBe('unconfirmed')
  expect(onRejected).not.toHaveBeenCalled()
  value.retry()
  expect(sent[2]).toEqual(sent[0])
})

test('an unconfirmed save whose retry the server refused is settled, so its draft can be dropped', async () => {
  const value = queue()
  value.update('settings', 'b', { immediate: true })
  replies[0].reject(new TypeError('offline'))
  await settle()
  value.retry()
  replies[1].reject(new IntakeRequestError(409, 'batch_archived'))
  await settle()
  expect(value.state()).toMatchObject({ blocked: null, lanes: { settings: 'rejected' } })
  expect(value.discardDrafts()).toBe(true)
  expect(value.state().dirty).toBe(false)
})

/** A queue whose settings save was refused, and whose logo lane replaces nothing. */
async function conflicted(onRejected = vi.fn()) {
  const value = queue()
  value.register('logo', { ...lane('logo'), independent: true, onRejected })
  value.update('settings', 'b', { immediate: true })
  replies[0].reject(new IntakeRequestError(412, 'setting_changed'))
  await settle()
  return { value, onRejected }
}

test('a lane that replaces nothing is sent during a conflict, which still waits for its choice', async () => {
  const { value } = await conflicted()
  value.update('instructions', 'x', { immediate: true })
  value.update('logo', 'file', { immediate: true })
  expect(sent.map(({ payload }) => payload)).toEqual(['b', 'file'])
  expect(value.state()).toMatchObject({ blocked: 'conflict', conflict: true })
  replies[1].resolve({ revision: '1' })
  await settle()
  await vi.advanceTimersByTimeAsync(5000)
  expect(sent).toHaveLength(2)
  expect(value.state()).toMatchObject({ blocked: 'conflict', lanes: { logo: 'saved' } })
})

test('an unconfirmed send during a conflict is retried exactly, and the conflict is still there', async () => {
  const { value } = await conflicted()
  value.update('logo', 'file', { immediate: true })
  replies[1].reject(new TypeError('offline'))
  await settle()
  expect(value.state()).toMatchObject({
    blocked: 'unconfirmed',
    unconfirmed: 'logo',
    conflict: true,
  })
  value.retry()
  expect(sent[2]).toEqual(sent[1])
  expect(value.state()).toMatchObject({ blocked: 'conflict', unconfirmed: null })
  replies[2].resolve({ revision: '1' })
  await settle()
  expect(value.state()).toMatchObject({ blocked: 'conflict', lanes: { settings: 'pending' } })
  expect(sent).toHaveLength(3)
})

test('an unconfirmed send can be dropped, which frees what waited for it', async () => {
  const value = queue()
  value.register('logo', { ...lane('logo'), independent: true })
  value.update('logo', 'file', { immediate: true })
  replies[0].reject(new TypeError('offline'))
  await settle()
  value.update('logo', 'another', { immediate: true })
  value.update('settings', 'b', { immediate: true })
  expect(sent).toHaveLength(1)
  value.discard('logo')
  expect(sent.map(({ payload }) => payload)).toEqual(['file', 'b'])
  expect(value.state()).toMatchObject({ blocked: null, lanes: { logo: 'saved' } })
})

test('a send on its way can’t be dropped, nor what waits behind it', async () => {
  const value = queue()
  value.update('settings', 'a', { immediate: true })
  value.update('settings', 'b', { immediate: true })
  value.discard('settings')
  replies[0].resolve({ revision: '2' })
  await settle()
  expect(sent.map(({ payload }) => payload)).toEqual(['a', 'b'])
})

test('dropping an unconfirmed send leaves a conflict as it was', async () => {
  const { value } = await conflicted()
  value.update('logo', 'file', { immediate: true })
  replies[1].reject(new TypeError('offline'))
  await settle()
  value.discard('logo')
  expect(value.state()).toMatchObject({ blocked: 'conflict', lanes: { settings: 'pending' } })
  expect(sent).toHaveLength(2)
})

test('a lane that replaces nothing is refused, and makes no conflict, by a revision that moved on', async () => {
  const value = queue()
  const onRejected = vi.fn()
  value.register('logo', { ...lane('logo'), independent: true, onRejected })
  value.update('logo', 'file', { immediate: true })
  replies[0].reject(new IntakeRequestError(412, 'revision_conflict'))
  await settle()
  expect(value.state()).toMatchObject({ blocked: null, conflict: false })
  expect(onRejected).toHaveBeenCalledWith('file', { kind: 'conflict', code: 'revision_conflict' })
})

test('what lost access held back is offered before a conflict’s choices, if it can go first', async () => {
  const { value } = await conflicted()
  value.setAccess(false)
  value.setAccess(true)
  expect(value.state().blocked).toBe('conflict')
  value.update('logo', 'file', { immediate: true })
  expect(value.state()).toMatchObject({ blocked: 'no_access', conflict: true })
  value.tryAgain()
  expect(sent.map(({ payload }) => payload)).toEqual(['b', 'file'])
  expect(value.state().blocked).toBe('conflict')
})

test('a conflict with only a logo left unsaved ends', async () => {
  const { value } = await conflicted()
  value.update('logo', 'file', { immediate: true })
  value.update('settings', null)
  expect(value.state()).toMatchObject({ blocked: null, conflict: false, dirty: true })
})
