import { expect, test, vi } from 'vitest'
import { GONE } from '#/capture/replan'
import type { Replan } from '#/capture/types'
import { createEditServer } from '#/test/edit-server'
import { partA, readBatch, ref } from '#/test/records-stage'
import { createEdits, type Sender } from './edits'
import { addedParameter, NO_PARAMETER, type AddedParameter } from './part-parameter'
import { partSourcing, type Sourcing } from './part-sourcing'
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
  edits.change(name, () => 'Theirs', ORIGINAL)
  edits.picked(name.key, token)
  expect(edits.unsaved(name.key)).toBe(false)
  expect(look().standing).toBe('resting')
})

test('a failed pick does not bring back an edit that was saved meanwhile', () => {
  const { edits, type, look, others } = page()
  type('Theirs')
  const token = edits.pick(name, ORIGINAL)
  others('Theirs')
  edits.picked(name.key, token)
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
  edits.change(name, () => 'Picked', 'Mine')
  edits.picked(name.key, token)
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
  edits.picked(name.key, token)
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
  edits.picked(name.key, token)
  expect(look()).toMatchObject({ text: 'Mine', standing: 'edited' })
})

test('a choice drops typed text that stood for something else', () => {
  const { edits, type, look } = page()
  type('Mine ')
  edits.change(name, () => 'Mine', ORIGINAL)
  expect(look()).toMatchObject({ text: 'Mine ', value: 'Mine' })
  edits.change(name, () => 'Picked', ORIGINAL)
  expect(look()).toMatchObject({ text: 'Picked', value: 'Picked' })
})

test('typing on after a save keeps the company another client chose since', async () => {
  const { edits, server, sender } = page()
  const supplier = partSourcing(partA, 'supplier')
  const start = supplier.read(readBatch)!
  edits.type(supplier, 'S-48 ', start)
  await edits.save(supplier, sender)
  const theirs: Sourcing = { company: ref(911, 'company'), code: 'S-48' }
  server.other(supplier as never, theirs)
  edits.read(server.read())
  edits.type(supplier, 'S-48 B', edits.look(supplier, start).saved)
  expect(edits.look(supplier, start)).toMatchObject({
    value: { ...theirs, code: 'S-48 B' },
    standing: 'edited',
  })
})

const added = addedParameter(partA)

const resistorType = (value: string): AddedParameter => ({
  template: { reference: ref(904, 'parameter_template'), label: 'Resistor type' },
  mapping: ref(906, 'category_parameter'),
  value,
})

/** Composition, which the Part has already. */
const composition = (value: string): AddedParameter => ({
  template: { reference: ref(903, 'parameter_template'), label: 'Composition' },
  mapping: ref(905, 'category_parameter'),
  value,
})

/** A page whose form for a new parameter holds Resistor type. */
function adding(text = 'Film') {
  const held = page()
  held.edits.change(added, () => resistorType(''), NO_PARAMETER)
  held.edits.type(added, text, NO_PARAMETER)
  return { ...held, view: () => held.edits.look(added, NO_PARAMETER) }
}

test('a parameter added leaves its form empty, whatever way it was typed', async () => {
  const { edits, sender, view } = adding('Film ')
  edits.leave(added.key)
  await edits.save(added, sender)
  expect(view()).toMatchObject({ value: NO_PARAMETER, text: '', standing: 'resting' })
})

test('the form stays while it is typed in, though the save is answered between two keys', async () => {
  const { edits, sender, view } = adding()
  await edits.save(added, sender)
  expect(view()).toMatchObject({ value: resistorType('Film'), text: 'Film', standing: 'resting' })
  edits.type(added, 'Film 2', view().saved)
  expect(view()).toMatchObject({ value: resistorType('Film 2'), canSave: true })
  edits.type(added, 'Film', view().saved)
  edits.leave(added.key)
  expect(view()).toMatchObject({ value: NO_PARAMETER, text: '' })
})

test('the same once another client added it, which the form then follows', () => {
  const { edits, server, view } = adding()
  server.other(added as never, resistorType('Film'))
  edits.read(server.read())
  expect(edits.unsaved(added.key)).toBe(false)
  server.other(added as never, resistorType('Wirewound'))
  edits.read(server.read())
  expect(view()).toMatchObject({ text: 'Wirewound', standing: 'resting' })

  // Removed and added again as it was first, which isn't what the form last showed.
  server.removeParameter(ref(904, 'parameter_template'))
  edits.read(server.read())
  server.other(added as never, resistorType('Film'))
  edits.read(server.read())
  expect(view()).toMatchObject({ value: resistorType('Wirewound'), standing: 'clash' })
})

test('a choice goes with the text a field still shows, though that was changed elsewhere', async () => {
  const { edits, server, sender } = page()
  const supplier = partSourcing(partA, 'supplier')

  const view = () => edits.look(supplier, supplier.read(readBatch)!)

  edits.change(supplier, () => ({ company: ref(909, 'company'), code: '' }), view().saved)
  edits.type(supplier, 'R-1 ', view().saved)
  await edits.save(supplier, sender)
  server.other(supplier as never, { company: ref(909, 'company'), code: 'R-2' })
  edits.read(server.read())
  expect(view().text).toBe('R-1 ')
  edits.change(supplier, (now) => ({ ...now, company: ref(911, 'company') }), view().saved)
  expect(view().value).toEqual({ company: ref(911, 'company'), code: 'R-1' })
})

test('what it holds is the operator’s again if it is removed while they are in its field', async () => {
  const { edits, server, sender, view } = adding()
  await edits.save(added, sender)
  server.removeParameter(ref(904, 'parameter_template'))
  edits.read(server.read())
  expect(view()).toMatchObject({ value: resistorType('Film'), standing: 'clash', canSave: false })
  edits.leave(added.key)
  expect(view()).toMatchObject({ value: resistorType('Film'), standing: 'clash' })
})

test('another window taking the focus empties a form that is saved, then or later', async () => {
  const { edits, sender, view } = adding('Film ')
  const saving = edits.save(added, sender)
  edits.away(added.key)
  expect(view(), 'not saved yet, so what is typed next joins on').toMatchObject({ text: 'Film ' })
  await saving
  expect(view()).toMatchObject({ value: NO_PARAMETER, text: '' })

  edits.change(added, () => composition('Carbon'), NO_PARAMETER)
  edits.discard(added.key)
  edits.enter(added.key)
  edits.change(added, () => resistorType('Film'), NO_PARAMETER)
  expect(view().value).toEqual(resistorType('Film'))
  edits.away(added.key)
  expect(view().value).toEqual(NO_PARAMETER)
})

test('another parameter chosen while one is saved is compared with its own saved value', async () => {
  const { edits, sender, view } = adding()
  const saving = edits.save(added, sender)
  edits.change(added, () => composition('Metal'), NO_PARAMETER, composition('Carbon'))
  await saving
  expect(view()).toMatchObject({ value: composition('Metal'), standing: 'edited', canSave: true })
})

test('a lost save is answered by a read, though its form has moved to another parameter', async () => {
  const { edits, server, lost, view } = adding()
  await edits.save(added, lost)
  edits.change(added, () => composition('Metal'), NO_PARAMETER, composition('Carbon'))
  expect(view().sending).toBe('unknown')
  edits.read(server.read())
  expect(view().sending).toBeUndefined()
})

test('a parameter another client added first is not replaced, though its form has moved on', async () => {
  const { edits, server, sender } = adding()
  server.other(added as never, resistorType('Wirewound'))

  let planned: ReturnType<Replan> | undefined

  await edits.save(added, {
    ...sender,
    send: async (_change, _revision, replan) => {
      edits.change(added, () => NO_PARAMETER, NO_PARAMETER)
      planned = replan(server.read())
      return false
    },
  })
  expect(planned).toHaveProperty('problem')
})

test('typing through what is saved keeps the form of a new parameter until it is left', () => {
  const { edits, server, view } = adding('4')
  server.other(added as never, resistorType('47'))
  edits.read(server.read())
  edits.keepMine(added)
  edits.type(added, '47', NO_PARAMETER)
  expect(edits.unsaved(added.key)).toBe(false)
  expect(view()).toMatchObject({ value: resistorType('47'), text: '47', standing: 'resting' })
  edits.type(added, '470', view().saved)
  expect(view()).toMatchObject({ value: resistorType('470'), standing: 'edited', canSave: true })
  edits.type(added, '47', view().saved)
  edits.leave(added.key)
  expect(view()).toMatchObject({ value: NO_PARAMETER, text: '' })
})
