import { sameSaved, type CaptureEditDto, type CaptureSnapshotDto } from '@invimport/contracts'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { expect, test } from 'vitest'
import { createEditServer, Refused, withRead } from '#/test/edit-server'
import { id, partA, readBatch, ref } from '#/test/records-stage'
import { createEdits, type Edits, type Sender } from './edits'
import { addedParameter, NO_PARAMETER, type AddedParameter } from './part-parameter'
import { partSourcing, type Sourcing } from './part-sourcing'
import { partDescription, partName, partTags } from './part-text'
import type { SavedValue } from './saved-value'

/*
 * Random orders of typing, choices, records being read, saves, lost replies, late reads and another client's saves, with
 * events landing between a save's own calls too. After every step:
 *
 * 1. This page replaced no saved value it had not shown.
 * 2. Nothing typed is gone unless it was saved or dropped by the operator.
 * 3. A value without an edit shows the newest read.
 * 4. What counts as unsaved is exactly what the operator has not saved.
 * 5. A save is offered only over a value the operator started from, chose to replace or saved
 *    here, and they are asked about any other.
 * 6. A key carries one request, and a save without an answer is not followed by another.
 *
 * When the events stop, every edit can be saved.
 */

const HARNESS = 'frontend/saved-value-edits'
const STEPS = 40

const added = addedParameter(partA)
const supplier = partSourcing(partA, 'supplier')

const VALUES = [
  partName(partA),
  partDescription(partA),
  partTags(partA),
  supplier,
  added,
] as SavedValue<unknown>[]

const AGAIN = id(950)

const START = withRead(readBatch, {
  ...readBatch.observations.find((item) => item.id === id(904))!,
  id: AGAIN,
})

/** What can be chosen in a form that holds more than what is typed. */
const COMPANIES = [ref(909, 'company'), ref(911, 'company'), null]
const TEMPLATES = [
  {
    template: { reference: ref(904, 'parameter_template'), label: 'Resistor type' },
    mapping: ref(906, 'category_parameter'),
  },
  // The same template read into the batch again, as another tab can have it.
  {
    template: {
      reference: { ...ref(904, 'parameter_template'), observation_id: AGAIN },
      label: 'Resistor type',
    },
    mapping: ref(906, 'category_parameter'),
  },
  // The Part has this one already, as when another client added it since the form was drawn.
  {
    template: { reference: ref(903, 'parameter_template'), label: 'Composition' },
    mapping: ref(905, 'category_parameter'),
  },
]

/** Whether its form would send it. */
function complete({ key }: SavedValue<unknown>, value: unknown) {
  if (key === supplier.key) {
    const { company, code } = value as Sourcing
    return company !== null && code !== ''
  }
  const parameter = value as AddedParameter
  return key !== added.key || Boolean(parameter.template && parameter.value)
}

// Text that passes through the same value written differently, and through what is saved.
const TEXTS = [
  'Bag',
  'Bag ',
  'Box',
  'Bo',
  'Carbon film resistor',
  'Through-hole',
  'SMD',
  'SMD, ',
  'Bag, Box',
  'Tin',
]

const generator = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const same = (left: unknown, right: unknown) =>
  left === undefined || right === undefined ? left === right : sameSaved(left, right)

async function run(seed: number) {
  const random = generator(seed)

  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!

  const trace: string[] = []
  const server = createEditServer(partA, START)
  const edits: Edits = createEdits()
  edits.read(server.read())
  const reads: CaptureSnapshotDto[] = [server.read()]

  /** What the operator did, kept apart from the store. */
  const typed = new Map<string, unknown>()
  /** Fields whose text was last typed in a way of its own, and so stays until they are left. */
  const ownText = new Set<string>()
  /** What each field shows as it was typed, until it is left or something is chosen over it. */
  const texts = new Map<string, string>()
  const drops = new Map<string, number>()
  /** The field with the cursor in it. */
  let using: string | null = null
  /** What the form being typed in was last seen to hold, when that was saved. */
  let resting: unknown
  const shown = new Map(VALUES.map((value) => [value.key, [value.read(START)]]))
  const tokens = new Map<string, number[]>()
  /** The saved value each edit may replace: the one it was started from, kept over or saved here. */
  const replaces = new Map<string, unknown>()
  const stale: [SavedValue<unknown>, number][] = []
  /** The save this page has sent, until it knows how it ended. */
  let open: { key: string; value: unknown } | null = null
  let intent: { asked: string; request: CaptureEditDto; key: string } | null = null
  let sending: Promise<unknown> | null = null
  let keys = 0
  let quiet = false

  const savedFor = (value: SavedValue<unknown>, batch = edits.latest()!) =>
    value.read(batch, view(value).value)

  const view = (value: SavedValue<unknown>) => edits.look(value, value.read(START))

  const settled = () => {
    open = null
    intent = null
  }

  /**
   * Marks as done what the page may stop showing: a value it now knows is saved. What was typed on
   * from a save still waiting isn't, since that save may yet change what is saved.
   */
  function noteSaved(batch: CaptureSnapshotDto) {
    for (const value of VALUES) {
      // What the cursor is in was saved and is now gone, so it is the operator's again.
      const about = value.key === using && resting !== undefined ? resting : undefined
      const left = about === undefined ? undefined : value.read(batch, about)
      if (left !== undefined && value.subject?.(left) !== value.subject?.(about)) {
        typed.set(value.key, value.parse(texts.get(value.key) ?? value.text(about), about))
        replaces.set(value.key, about)
        resting = undefined
      }
      if (open?.key === value.key && same(open.value, value.read(batch, open.value))) {
        replaces.set(value.key, open.value)
      }
      const mine = typed.get(value.key)
      if (!typed.has(value.key) || !same(mine, value.read(batch, mine))) {
        continue
      }
      // Their field holds what is saved, so what they type next is over that.
      replaces.set(value.key, mine)
      if (open?.key !== value.key || same(mine, open.value)) {
        typed.delete(value.key)
      }
    }
  }

  /** What the page had shown before an event, since a save may only replace that. */
  function noteShown() {
    for (const value of VALUES) {
      const { saved } = view(value)
      if (saved !== undefined) {
        shown.get(value.key)!.push(saved)
      }
    }
  }

  function leave(value: SavedValue<unknown>) {
    edits.leave(value.key)
    ownText.delete(value.key)
    texts.delete(value.key)
    if (using === value.key) {
      using = null
    }
  }

  /** The cursor is put in a field, which takes it out of any other. */
  function enter(value: SavedValue<unknown>) {
    VALUES.filter(({ key }) => key === using && key !== value.key).forEach(leave)
    using = value.key
  }

  /** A field that can't be typed in is left, as `SavedInput` does. */
  function leaveGone() {
    VALUES.filter((value) => value.key === using && view(value).gone).forEach(leave)
  }

  const about = (value: SavedValue<unknown>) => value.subject?.(view(value).value)

  /** What each form is about, before an event in which nobody chooses. */
  let abouts = new Map(VALUES.map((value) => [value.key, about(value)]))

  /** After something was chosen or dropped, which is what may change it. */
  const noteAbout = (value: SavedValue<unknown>) => abouts.set(value.key, about(value))

  /** The rules that hold after every event, whatever it was. */
  function checkForm(value: SavedValue<unknown>, what: string) {
    const seen = view(value)
    const unsaved = edits.unsaved(value.key)
    if (using === value.key) {
      expect(about(value), `${what}: a form went while it was typed in`).toBe(abouts.get(value.key))
    } else if (value.subject && !unsaved && !seen.gone) {
      expect(about(value), `${what}: a form that is done is not empty`).toBe('')
    }
    if (!texts.has(value.key)) {
      expect(seen.text, `${what}: a field that was left shows typed text`).toBe(
        value.text(seen.value),
      )
    } else if (unsaved || ownText.has(value.key)) {
      expect(seen.text, `${what}: the field changed what was typed`).toBe(texts.get(value.key))
    }
    expect(seen.standing === 'reading', `${what}: waits for a read`).toBe(
      tokens.has(value.key) && !seen.gone,
    )
    expect(seen.sending, `${what}: the save that waits`).toBe(
      open?.key === value.key ? (sending ? 'sending' : 'unknown') : undefined,
    )
    if (seen.sending === 'unknown') {
      const now = value.read(edits.latest()!, open!.value)
      const later = BigInt(edits.latest()!.revision) > BigInt(intent!.request.expected_revision)
      expect(later && same(open!.value, now), `${what}: a read answers a lost save`).toBe(false)
    }
    expect(seen.canSave && (open !== null || seen.standing !== 'edited'), `${what}: may save`).toBe(
      false,
    )
    expect(seen.refused && !unsaved, `${what}: a refusal outlived its edit`).toBe(false)
    expect(seen.drops, `${what}: edits dropped`).toBe(drops.get(value.key) ?? 0)
    if (!unsaved && !ownText.has(value.key)) {
      // It shows what is saved from here, and follows that.
      texts.delete(value.key)
    }
  }

  function check(what: string) {
    leaveGone()
    noteShown()
    for (const value of VALUES) {
      checkForm(value, what)
      const seen = view(value)
      if (using === value.key) {
        resting = value.subject && !edits.unsaved(value.key) ? seen.value : undefined
      }
      const newest = savedFor(value)
      const picking = tokens.has(value.key)
      if (!edits.unsaved(value.key) && newest !== undefined && !ownText.has(value.key)) {
        expect(seen.text, `${what}: an old value still shown`).toBe(value.text(newest))
      }
      if (typed.has(value.key)) {
        expect(same(seen.value, typed.get(value.key)), `${what}: typed text went`).toBe(true)
      } else if (!picking && open?.key !== value.key && newest !== undefined) {
        expect(seen.value, `${what}: not the newest read`).toEqual(newest)
      }
      if (newest !== undefined && !picking) {
        const mayReplace =
          same(replaces.get(value.key), newest) ||
          (open?.key === value.key && same(open.value, newest))
        expect(!seen.canSave || mayReplace, `${what}: saves over what nobody chose`).toBe(true)
        expect(seen.standing === 'clash' && mayReplace, `${what}: asks for nothing`).toBe(false)
      }
      const mine =
        picking ||
        open?.key === value.key ||
        (typed.has(value.key) && !same(typed.get(value.key), newest))
      expect(edits.unsaved(value.key), `${what}: unsaved ${value.key}`).toBe(mine)
    }
    abouts = new Map(VALUES.map((value) => [value.key, about(value)]))
  }

  const gap = async (name: string) => {
    await Promise.resolve()
    while (!quiet && random() < 0.5) {
      await step(`${name}>`)
    }
  }

  // As `commit` in `Batch` answers: the batch, false when nothing was saved, or null.
  const sender: Sender = {
    async send(change, revision, replan) {
      const first = { expected_revision: revision, change } as CaptureEditDto
      const asked = JSON.stringify(first)
      expect(intent === null || intent.asked === asked, 'another save before an answer').toBe(true)
      intent ??= { asked, request: first, key: `key-${(keys += 1)}` }
      for (let again = 0; ; again += 1) {
        await gap('send')
        const before = server.read()
        try {
          const lost = !quiet && random() < 0.25
          if (lost && random() < 0.5) {
            return null
          }
          const reply = server.edit(intent.request, intent.key)
          if (reply === server.read() && reply !== before) {
            for (const value of VALUES) {
              const about = open!.key === value.key ? open!.value : undefined
              const was = value.read(before, about)
              if (!same(was, value.read(reply, about))) {
                const known = shown.get(value.key)!.some((item) => same(item, was))
                expect(known, `replaced ${JSON.stringify(was)}, which was never shown`).toBe(true)
              }
            }
          }
          if (lost) {
            return null
          }
          await gap('answer')
          return reply
        } catch (error) {
          if (!(error instanceof Refused)) {
            throw error
          }
          if (error.status !== 412 || again === 3) {
            return false
          }
          await gap('read')
          const latest = server.read()
          reads.push(latest)
          noteSaved(latest)
          const next = replan(latest)
          if ('problem' in next) {
            return false
          }
          intent = {
            asked,
            request: { expected_revision: latest.revision, change: next.change },
            key: `key-${(keys += 1)}`,
          }
        }
      }
    },
    forget() {
      replaces.set(open!.key, open!.value)
      settled()
    },
  }

  /** Runs one save to its end, and notes what it showed about the value sent. */
  async function finish(value: SavedValue<unknown>, sent: unknown, save: () => Promise<unknown>) {
    sending = save()
    const outcome = await sending
    sending = null
    if (outcome !== null) {
      settled()
    }
    if (outcome) {
      const on = typed.has(value.key) ? typed.get(value.key) : sent
      if (value.subject?.(on) === value.subject?.(sent)) {
        replaces.set(value.key, sent)
      }
    }
    if (outcome && typed.has(value.key) && same(typed.get(value.key), sent)) {
      typed.delete(value.key)
    }
    noteSaved(edits.latest()!)
  }

  /**
   * Typing or picking where nothing is unsaved starts from the newest value, unless the field
   * still shows text typed over an earlier one.
   */
  function starts(value: SavedValue<unknown>) {
    const { text, saved } = view(value)
    if (!edits.unsaved(value.key) && text === value.text(saved)) {
      replaces.set(value.key, saved)
    }
  }

  /** Notes what the operator's own value is now, and whether that leaves anything unsaved. */
  function operatorHas(value: SavedValue<unknown>, meant: unknown) {
    const newest = value.read(edits.latest()!, meant)
    typed.set(value.key, meant)
    if (same(meant, newest)) {
      replaces.set(value.key, newest)
      if (open?.key !== value.key || same(meant, open.value)) {
        typed.delete(value.key)
      }
    }
  }

  function noteText(value: SavedValue<unknown>) {
    const { text, value: held } = view(value)
    if (text === value.text(held)) {
      ownText.delete(value.key)
    } else {
      ownText.add(value.key)
    }
  }

  /** Chooses in the form: the part of a value that isn't typed, or else the whole. */
  function choose(value: SavedValue<unknown>) {
    const now = view(value)
    const whole = value.parse(pick(TEXTS), now.value)

    let next: (held: unknown) => unknown = () => whole

    let over: unknown
    if (value.key === supplier.key) {
      const company = pick(COMPANIES)
      next = (held) => ({ ...(held as Sourcing), company })
    } else if (value.key === added.key) {
      const chosen = random() < 0.2 ? null : pick(TEMPLATES)
      next = (held) => (chosen ? { ...(held as AddedParameter), ...chosen } : NO_PARAMETER)
      over = NO_PARAMETER
    }
    const meant = next(ownText.has(value.key) ? value.parse(now.text, now.value) : now.value)
    starts(value)
    if (over !== undefined) {
      replaces.set(value.key, over)
    }
    edits.change(value, next, now.saved, over)
    noteText(value)
    if (!ownText.has(value.key)) {
      texts.delete(value.key)
    }
    noteAbout(value)
    operatorHas(value, meant)
  }

  /** The operator drops an edit with a button, so its field is left first. */
  function dropped(value: SavedValue<unknown>, mine: boolean) {
    leave(value)
    if (!mine && edits.unsaved(value.key)) {
      drops.set(value.key, (drops.get(value.key) ?? 0) + 1)
    }
    edits.discard(value.key)
    if (!mine) {
      typed.delete(value.key)
      tokens.delete(value.key)
    }
    noteAbout(value)
  }

  function endRead(value: SavedValue<unknown>, token: number) {
    const left = tokens.get(value.key)!.filter((other) => other !== token)
    if (left.length > 0) {
      tokens.set(value.key, left)
    } else {
      tokens.delete(value.key)
    }
    edits.picked(value.key, token)
  }

  type Event = { when: () => boolean; do: () => Promise<void> | void }

  const events = (value: SavedValue<unknown>): Record<string, Event> => {
    const now = view(value)
    const mine = open?.key === value.key
    return {
      type: {
        when: () => !now.gone,
        do: () => {
          // Often what is saved, as the field would show it.
          const text = random() < 0.2 ? value.text(now.saved) : pick(TEXTS)
          const newest = savedFor(value)
          const parsed = value.parse(text, now.value)
          enter(value)
          starts(value)
          edits.type(value, text, now.saved)
          texts.set(value.key, text)
          noteText(value)

          // What is saved, or was, can hold what typed text can't say, and is then meant by it.
          const means = (held: unknown) =>
            held !== undefined && value.text(held) === text && same(value.parse(text, held), parsed)

          const meant = [newest, view(value).value, parsed].find(means) ?? parsed
          operatorHas(value, meant)
        },
      },
      choose: {
        when: () => !now.gone,
        do: () => {
          leave(value)
          choose(value)
        },
      },
      // The cursor is put in a field that is there.
      enter: {
        when: () => !now.gone && about(value) !== '',
        do: () => {
          enter(value)
          edits.enter(value.key)
        },
      },
      leave: { when: () => true, do: () => leave(value) },
      // Another window takes the focus. What was typed stays, as the next key joins on.
      away: {
        when: () => using === value.key,
        do: () => {
          edits.away(value.key)
          using = null
          if (value.subject && !edits.unsaved(value.key)) {
            ownText.delete(value.key)
            texts.delete(value.key)
          }
        },
      },
      pick: {
        when: () => !now.gone && (tokens.get(value.key)?.length ?? 0) < 2,
        do: () => {
          starts(value)
          const token = edits.pick(value, now.saved)
          tokens.set(value.key, [...(tokens.get(value.key) ?? []), token])
        },
      },
      picked: {
        when: () => tokens.has(value.key),
        do: () => {
          const token = pick(tokens.get(value.key)!)
          // What was read is chosen first, and only then is the read over.
          if (random() < 0.7 && !now.gone) {
            choose(value)
          }
          endRead(value, token)
          noteSaved(edits.latest()!)
          stale.push([value, token])
        },
      },
      overtaken: {
        when: () => stale.length > 0,
        do: () => {
          const [from, token] = pick(stale)
          const before = view(from)
          edits.picked(from.key, token)
          expect(view(from), 'a read ended twice').toEqual(before)
        },
      },
      save: {
        when: () => now.canSave && sending === null && complete(value, now.value),
        do: async () => {
          if (random() < 0.5) {
            leave(value)
          }
          open = { key: value.key, value: now.value }
          await finish(value, now.value, () => edits.save(value, sender))
        },
      },
      again: {
        when: () => now.sending === 'unknown' && sending === null,
        do: () => finish(value, open!.value, () => edits.again(sender)),
      },
      keep: {
        when: () => now.standing === 'clash',
        do: () => {
          edits.keepMine(value)
          if (mine) {
            expect(view(value).standing, 'chosen before the save is known to have ended').toBe(
              'clash',
            )
          } else {
            replaces.set(value.key, now.saved)
          }
        },
      },
      take: {
        when: () => now.standing === 'clash',
        do: () => {
          dropped(value, mine)
        },
      },
      discard: {
        when: () => edits.unsaved(value.key),
        do: () => {
          dropped(value, mine)
        },
      },
      // The operator loads the saved values, which gives up an unanswered save.
      load: {
        when: () => sending === null,
        do: () => {
          const latest = server.read()
          reads.push(latest)
          noteSaved(latest)
          edits.loaded(latest)
          settled()
          noteSaved(latest)
        },
      },
      other: {
        when: server.hasPart,
        do: () => {
          const about =
            value.key === added.key ? { ...NO_PARAMETER, ...pick(TEMPLATES) } : undefined
          const had = value.read(server.read(), about)
          // A saved tag can hold a comma, which typed text can't say.
          const next =
            value.label === 'Tags' && random() < 0.3
              ? ['Bag, Box']
              : value.parse(pick(TEXTS), about ?? had)
          if (!same(next, had)) {
            server.other(value, next)
          }
        },
      },
      // Another client makes the same edit.
      same: {
        when: () =>
          server.hasPart() &&
          typed.has(value.key) &&
          complete(value, typed.get(value.key)) &&
          !same(typed.get(value.key), value.read(server.read(), typed.get(value.key))),
        do: () => server.other(value, typed.get(value.key)),
      },
      // Another client removes the parameter the form is about, which may be this page's own.
      remove: {
        when: () => {
          const held = value.read(server.read(), now.value)
          return value.key === added.key && server.hasPart() && value.subject!(held) !== ''
        },
        do: () => server.removeParameter((now.value as AddedParameter).template!.reference),
      },
      unrelated: { when: () => true, do: server.unrelated },
      takePart: { when: server.hasPart, do: server.takePart },
      givePart: { when: () => !server.hasPart(), do: server.givePart },
      readNow: {
        when: () => true,
        do: () => {
          reads.push(server.read())
          edits.read(server.read())
          noteSaved(edits.latest()!)
        },
      },
      readLate: { when: () => true, do: () => edits.read(pick(reads)) },
    }
  }

  async function step(prefix = '') {
    // Half the events meet the value being saved, where the order matters most.
    const saving = VALUES.find(({ key }) => key === open?.key)
    const value = saving && random() < 0.5 ? saving : pick(VALUES)
    const possible = Object.entries(events(value)).filter(([, { when }]) => when())
    // A save needs several events before it, so it is taken more often than chance would.
    const sends = possible.filter(([event]) => ['save', 'again', 'keep'].includes(event))
    const [name, { do: take }] = pick(sends.length > 0 && random() < 0.4 ? sends : possible)
    trace.push(`${prefix}${name}:${value.label}`)
    await take()
    check(name)
  }

  try {
    for (let count = 0; count < STEPS; count += 1) {
      await step()
    }

    // The events stop: what is left can be settled by the operator.
    quiet = true
    if (!server.hasPart()) {
      server.givePart()
    }
    trace.push('end')
    edits.read(server.read())
    noteSaved(edits.latest()!)
    for (const value of VALUES) {
      tokens.get(value.key)?.forEach((token) => endRead(value, token))
      if (view(value).sending === 'unknown') {
        await finish(value, open!.value, () => edits.again(sender))
        edits.read(server.read())
        noteSaved(edits.latest()!)
      }
    }
    noteShown()
    for (const value of VALUES) {
      if (view(value).standing === 'clash') {
        edits.keepMine(value)
        replaces.set(value.key, view(value).saved)
      }
      if (!complete(value, view(value).value)) {
        dropped(value, false)
      }
      if (edits.unsaved(value.key)) {
        const mine = view(value).value
        open = { key: value.key, value: mine }
        await finish(value, mine, () => edits.save(value, sender))
        expect(value.read(server.read(), mine)).toEqual(mine)
      }
      check('the end')
      expect(edits.unsaved(value.key)).toBe(false)
    }
  } catch (error) {
    throw new Error(`seed ${seed} failed after: ${trace.join(', ')}`, { cause: error })
  }
  return trace
}

test('an edit is never lost or saved over a value nobody was shown, whatever the order', async () => {
  const taken = new Set<string>()
  const executed = executedTuples(HARNESS, 'default')
  for (let seed = 1; seed <= runs(HARNESS); seed += 1) {
    executed.add(seed, STEPS)
    for (const name of await run(seed)) {
      taken.add(name.split(':')[0]!.split('>').at(-1)!)
    }
  }
  if (fullCorpus()) {
    expect([...taken].sort()).toEqual(
      [
        ...[
          'again',
          'away',
          'choose',
          'discard',
          'end',
          'enter',
          'givePart',
          'keep',
          'leave',
          'load',
          'other',
          'overtaken',
          'remove',
        ],
        ...['pick', 'picked', 'readLate', 'readNow', 'same', 'save', 'take', 'takePart', 'type'],
        'unrelated',
      ].sort(),
    )
  }
  executed.report()
})
