import { expect, test, vi } from 'vitest'
import { GONE } from '#/capture/replan'
import type { Replan } from '#/capture/types'
import { createEditServer } from '#/test/edit-server'
import { partA, readBatch } from '#/test/records-stage'
import { createEdits, type Sender } from './edits'
import { partDescription, partName } from './part-text'

// One order of events each. `edits.sequence.test.ts` checks the same rules over random ones.

const name = partName(partA)
const ORIGINAL = name.read(readBatch)!

function page() {
  const server = createEditServer(partA, readBatch)
  const edits = createEdits()
  edits.read(readBatch)
  let key = 0

  const sent = (send: Sender['send']): Sender => ({ send, forget: () => {} })

  /** Saves, and planned again when the batch moved on, as `commit` in `Batch` does. */
  const sender = sent(async (change, revision, replan) => {
    key += 1
    if (revision === server.read().revision) {
      return server.edit({ expected_revision: revision, change }, String(key))
    }
    const next = replan(server.read())
    const { revision: latest } = server.read()
    return 'problem' in next
      ? false
      : server.edit({ expected_revision: latest, change: next.change }, `${key} again`)
  })

  const lost = sent(async (change, revision) => {
    server.edit({ expected_revision: revision, change }, 'lost')
    return null
  })

  /** The lost save sent again with its own key, whose first answer it gets. */
  const resent = sent(async (change, revision) =>
    server.edit({ expected_revision: revision, change }, 'lost'),
  )

  return {
    edits,
    server,
    sender,
    lost,
    resent,
    never: sent(async () => null),
    refused: sent(async () => false as const),
    type: (text: string) => edits.type(name, text, edits.look(name, ORIGINAL).saved),
    look: () => edits.look(name, ORIGINAL),
    others: (next: string) => {
      server.other(name as never, next)
      edits.read(server.read())
    },
  }
}

test('a value another client put back is shown, once it is read', async () => {
  const { edits, sender, type, look, others } = page()
  type('Mine')
  edits.leave(name.key)
  await edits.save(name, sender)
  expect(look()).toMatchObject({ value: 'Mine', standing: 'resting' })
  others(ORIGINAL)
  expect(look()).toMatchObject({ text: ORIGINAL, standing: 'resting', canSave: false })
})

test('a pick of what another client has just saved leaves nothing unsaved', () => {
  const { edits, look, others } = page()
  const token = edits.pick(name, ORIGINAL)
  others('Theirs')
  edits.picked(name, token, () => 'Theirs')
  expect(edits.unsaved(name.key)).toBe(false)
  expect(look().standing).toBe('resting')
})

test('a failed pick does not bring back an edit that was saved meanwhile', () => {
  const { edits, type, look, others } = page()
  type('Theirs')
  const token = edits.pick(name, ORIGINAL)
  others('Theirs')
  edits.picked(name, token)
  expect(edits.unsaved(name.key)).toBe(false)
  others('Later')
  expect(look()).toMatchObject({ value: 'Later', standing: 'resting' })
})

test('a save finishing keeps a pick still being read', async () => {
  const { edits, server, sender, type, look } = page()
  type('Mine')
  const saving = edits.save(name, sender)
  const token = edits.pick(name, 'Mine')
  await saving
  expect(name.read(server.read())).toBe('Mine')
  expect(look().standing).toBe('reading')
  edits.picked(name, token, () => 'Picked')
  expect(look()).toMatchObject({ value: 'Picked', standing: 'edited', canSave: true })
})

test('typing on during a save gives it no leave to replace what was typed', async () => {
  const { edits, server, sender, type } = page()
  type('Mine')
  server.other(name as never, 'Theirs')
  const saving = edits.save(name, {
    ...sender,
    send: (change, revision, replan) => {
      // What another client has just saved, before this page has read it.
      type('Theirs')
      return sender.send(change, revision, replan)
    },
  })
  expect(await saving).toBe(false)
  expect(name.read(server.read())).toBe('Theirs')
})

test('a save seen to land, and then refused, asks nothing', async () => {
  const { edits, type, look, others } = page()
  type('Mine')
  await edits.save(name, {
    send: async () => {
      others('Mine')
      others('Later')
      return false
    },
    forget: () => {},
  })
  expect(edits.unsaved(name.key)).toBe(false)
  expect(look()).toMatchObject({ value: 'Later', standing: 'resting' })
})

test('a lost save a later read shows needs no answer, and its request is given up', async () => {
  const { edits, server, lost, type, look } = page()
  let forgotten = 0
  type('Mine')
  await edits.save(name, { ...lost, forget: () => (forgotten += 1) })
  expect(look().sending).toBe('unknown')
  edits.read(server.read())
  expect(forgotten).toBe(1)
  expect(look()).toMatchObject({ standing: 'resting' })
  expect(look().sending).toBeUndefined()
})

test('what was typed on from a lost save is asked about once someone undoes that save', async () => {
  const { edits, lost, resent, type, look, others } = page()
  type('Mine')
  await edits.save(name, lost)
  type('Mine too')
  others(ORIGINAL)
  await edits.again(resent)
  expect(look()).toMatchObject({ value: 'Mine too', standing: 'clash', canSave: false })
})

test('loading saved values gives up a save that never landed, and keeps the edit', async () => {
  const { edits, server, never, type, look } = page()
  type('Mine')
  await edits.save(name, never)
  edits.discard(name.key)
  expect(look().value, 'kept until the save is known to have ended').toBe('Mine')
  edits.loaded(server.read())
  expect(look()).toMatchObject({ value: 'Mine', standing: 'edited', canSave: true })
  edits.discard(name.key)
  expect(look()).toMatchObject({ value: ORIGINAL, standing: 'resting' })
})

test('dropping everything leaves only the edit whose save waits', async () => {
  const { edits, never, type } = page()
  const description = partDescription(partA)
  type('Mine')
  edits.type(description, 'Axial', null)
  await edits.save(name, never)
  edits.clear()
  expect(edits.unsaved(name.key)).toBe(true)
  expect(edits.unsaved(description.key)).toBe(false)
})

test('a refused save keeps the edit, which can be saved again', async () => {
  const { edits, refused, type, look } = page()
  type('Mine')
  expect(await edits.save(name, refused)).toBe(false)
  expect(look()).toMatchObject({ value: 'Mine', standing: 'edited', canSave: true, refused: true })
})

test('what was refused is forgotten with its edit, once answered, on a load and on the next save', async () => {
  const { edits, server, sender, refused, never, type, look, others } = page()

  const refuse = async () => {
    type('Mine')
    await edits.save(name, refused)
    type('Mine too')
    expect(look().refused, 'typing on settles nothing').toBe(true)
  }

  await refuse()
  edits.discard(name.key)
  type('Another')
  expect(look().refused).toBe(false)
  await refuse()
  edits.loaded(server.read())
  expect(look()).toMatchObject({ refused: false, value: 'Mine too' })
  await refuse()
  others('Theirs')
  expect(look()).toMatchObject({ standing: 'clash', refused: true })
  edits.keepMine(name)
  expect(look()).toMatchObject({ standing: 'edited', refused: false })
  await refuse()
  const token = edits.pick(name, 'Mine too')
  edits.loaded(server.read())
  edits.picked(name, token)
  expect(look()).toMatchObject({ refused: false, value: 'Mine too' })
  await refuse()
  type('Theirs')
  type('Another')
  expect(look().refused).toBe(false)
  await refuse()
  await edits.save(name, never)
  expect(look()).toMatchObject({ refused: false, sending: 'unknown' })
  await edits.again(sender)
  expect(look().refused).toBe(false)
})

test('before the batch is read, a field shows what it was given and saves nothing', async () => {
  const edits = createEdits()
  expect(edits.look(name, 'Restored')).toMatchObject({ value: 'Restored', canSave: false })
  edits.read(readBatch)
  expect(edits.look(name, 'Restored').value).toBe(ORIGINAL)
})

test('work is dropped only once the running save is answered', async () => {
  const { edits, server, type } = page()

  let reply: (batch: typeof readBatch) => void = () => {}

  type('Mine')
  const saving = edits.save(name, {
    send: () => new Promise((resolve) => (reply = resolve)),
    forget: () => {},
  })
  const load = vi.fn(async () => true)
  let settled = false
  const waited = edits.settled(load).then(() => (settled = true))
  await Promise.resolve()
  expect(settled).toBe(false)
  server.other(name as never, 'Mine')
  reply(server.read())
  await Promise.all([saving, waited])
  expect(load).not.toHaveBeenCalled()
})

test('a save without an answer is read before anything is dropped', async () => {
  const { edits, never, type } = page()
  type('Mine')
  await edits.save(name, never)
  expect(await edits.settled(async () => false)).toBe(false)
  expect(await edits.settled(async () => true)).toBe(true)
})

test('a save for a Part no longer being created says so, and asks for no choice', async () => {
  const { edits, server, type, look } = page()
  type('Mine')
  server.takePart()
  let planned: ReturnType<Replan> | undefined
  await edits.save(name, {
    send: async (_change, _revision, replan) => {
      planned = replan(server.read())
      return false
    },
    forget: () => {},
  })
  expect(planned).toEqual({ problem: GONE })
  expect(look()).toMatchObject({ value: 'Mine', standing: 'gone', canSave: false })
})

test('a field put back to what is saved follows a later save, though it was not left', () => {
  const { type, look, others } = page()
  type('Mine')
  type(ORIGINAL)
  others('Theirs')
  expect(look()).toMatchObject({ text: 'Theirs', value: 'Theirs', standing: 'resting' })
  type('Theirs ')
  expect(look(), 'a key never changes what is typed').toMatchObject({
    text: 'Theirs ',
    standing: 'resting',
  })
})

test('a field left while a pick was read shows its value as saved once the pick fails', () => {
  const { edits, type, look } = page()
  type('Mine ')
  const token = edits.pick(name, ORIGINAL)
  edits.leave(name.key)
  edits.picked(name, token)
  expect(look()).toMatchObject({ text: 'Mine', standing: 'edited' })
})

test('a saved value that changes under typed text is asked about at once', () => {
  const { edits, type, look, others } = page()
  type(`${ORIGINAL} `)
  expect(edits.unsaved(name.key)).toBe(false)
  others('Theirs')
  expect(look()).toMatchObject({ text: `${ORIGINAL} `, saved: 'Theirs', standing: 'clash' })
  type(`${ORIGINAL} 5%`)
  expect(look()).toMatchObject({ standing: 'clash', canSave: false })
  edits.leave(name.key)
  expect(look(), 'leaving the field answers nothing').toMatchObject({ standing: 'clash' })
  edits.discard(name.key)
  expect(look()).toMatchObject({ text: 'Theirs', standing: 'resting' })
})

test('so is one that changes while what was just saved is still shown as typed', async () => {
  const { edits, sender, type, look, others } = page()
  type('Mine ')
  await edits.save(name, sender)
  expect(look()).toMatchObject({ text: 'Mine ', standing: 'resting' })
  others('Theirs')
  expect(look()).toMatchObject({ text: 'Mine ', value: 'Mine', standing: 'clash' })
  edits.keepMine(name)
  expect(look()).toMatchObject({ value: 'Mine', standing: 'edited', canSave: true })
})

test('a field keeps what it showed while a record is read, which replaces no newer value', () => {
  const { edits, look, others } = page()
  const failed = edits.pick(name, ORIGINAL)
  const read = edits.pick(name, ORIGINAL)
  others('Theirs')
  expect(look()).toMatchObject({ value: ORIGINAL, standing: 'reading' })
  edits.picked(name, failed)
  edits.picked(name, read, (was) => `${was} picked`)
  expect(look()).toMatchObject({ value: `${ORIGINAL} picked`, standing: 'clash', canSave: false })
})

test('a read whose edit was dropped gives nothing, in a later edit either', () => {
  const { edits, type, look } = page()
  const token = edits.pick(name, ORIGINAL)
  edits.discard(name.key)
  type('Mine')
  edits.pick(name, ORIGINAL)
  edits.picked(name, token, () => 'Late')
  expect(look()).toMatchObject({ value: 'Mine', standing: 'reading' })
})

test('an older answer doesn’t bring back what the field showed before', async () => {
  const { edits, server, type, look, others } = page()
  type('Mine')
  await edits.save(name, {
    send: async (change, revision) => {
      const answer = server.edit({ expected_revision: revision, change }, 'slow')
      others('Theirs')
      type('Theirs')
      type('Theirs too')
      return answer
    },
    forget: () => {},
  })
  expect(look()).toMatchObject({ value: 'Theirs too', standing: 'edited', canSave: true })
})

test('a field that goes with its Part keeps only what wasn’t saved', () => {
  const { edits, server, type } = page()
  const description = partDescription(partA)
  type(`${ORIGINAL} `)
  edits.type(description, 'Axial', null)
  server.takePart()
  edits.read(server.read())
  expect(edits.unsaved(name.key)).toBe(false)
  expect(edits.unsaved(description.key)).toBe(true)
})
