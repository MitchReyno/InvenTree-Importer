import { sameSaved, type CaptureEditDto, type CaptureSnapshotDto } from '@invimport/contracts'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { expect, test } from 'vitest'
import { createEditServer, Refused } from '#/test/edit-server'
import { partA, readBatch } from '#/test/records-stage'
import { createEdits, type Edits, type Sender } from './edits'
import { partDescription, partName, partTags } from './part-text'
import type { SavedValue } from './saved-value'

/*
 * Random orders of typing, picks, saves, lost replies, late reads and another client's saves, with
 * events landing between a save's own calls too. After every step:
 *
 * 1. This page replaced no saved value it had not shown.
 * 2. Nothing typed is gone unless it was saved or dropped by the operator.
 * 3. A value nobody is editing shows the newest read.
 * 4. What counts as unsaved is exactly what the operator has not saved.
 * 5. A save is offered only over the saved value its field last showed, chose to replace or saved
 *    here, and the operator is asked about any other, also when they only typed a space.
 * 6. A key carries one request, and a save without an answer is not followed by another.
 *
 * When the events stop, every edit can be saved.
 */

const HARNESS = 'frontend/saved-value-edits'
const STEPS = 40

const VALUES = [partName(partA), partDescription(partA), partTags(partA)] as SavedValue<unknown>[]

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

  // One value meets most of an order's events, as it is several on one that go wrong.
  const most = pick(VALUES)

  const trace: string[] = []
  const server = createEditServer(partA, readBatch)
  const edits: Edits = createEdits()
  edits.read(server.read())
  const reads: CaptureSnapshotDto[] = [server.read()]

  /** What each field shows that is the operator's, kept apart from the store. */
  const typed = new Map<string, unknown>()
  /** Fields whose text was last typed in a way of its own, and so stays until they are left. */
  const ownText = new Set<string>()
  const shown = new Map(VALUES.map((value) => [value.key, [value.read(readBatch)]]))
  const tokens = new Map<string, number[]>()
  /** The saved value each field last showed, and the revision it was saved at. */
  const replaces = new Map<string, { saved: unknown; at: bigint }>()
  /** Whose operator's value is what was last read. */
  const done = new Set<string>()
  const stale: (readonly [string, number])[] = []
  /** The save this page has sent, until it knows how it ended. */
  let open: { key: string; value: unknown } | null = null
  let intent: { asked: string; request: CaptureEditDto; key: string } | null = null
  let sending: Promise<unknown> | null = null
  let keys = 0
  let quiet = false

  const view = (value: SavedValue<unknown>) => edits.look(value, value.read(readBatch))

  const settled = () => {
    open = null
    intent = null
  }

  const replace = (key: string, saved: unknown, at = edits.latest()!.revision) =>
    replaces.set(key, { saved, at: BigInt(at) })

  function forgetTyped(key: string) {
    typed.delete(key)
    ownText.delete(key)
  }

  /**
   * Marks as done what the page may stop showing: a value it now knows is saved. What was typed on
   * from a save still waiting isn't, since that save may yet change what is saved. Nor is text in
   * a way of its own, until its field is left.
   */
  function noteSaved(batch: CaptureSnapshotDto) {
    for (const value of VALUES) {
      const { key } = value
      const saved = value.read(batch)
      if (saved === undefined) {
        // The field went, and held nothing that wasn't saved.
        if (done.has(key)) {
          forgetTyped(key)
        }
        done.delete(key)
        continue
      }
      if (open?.key === key && same(open.value, saved)) {
        replace(key, saved, batch.revision)
      }
      done.delete(key)
      if (!typed.has(key) || !same(typed.get(key), saved)) {
        continue
      }
      // Their field holds what is saved, so what they type next is over that.
      replace(key, saved, batch.revision)
      if (open?.key === key) {
        if (same(saved, open.value) && !ownText.has(key)) {
          forgetTyped(key)
        }
      } else if (ownText.has(key)) {
        done.add(key)
      } else {
        forgetTyped(key)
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

  function check(what: string) {
    noteShown()
    for (const value of VALUES) {
      const seen = view(value)
      const newest = value.read(edits.latest()!)
      const picking = tokens.has(value.key)
      if (!edits.unsaved(value.key) && newest !== undefined && !ownText.has(value.key)) {
        expect(seen.text, `${what}: an old value still shown`).toBe(value.text(newest))
      }
      if (typed.has(value.key)) {
        expect(same(seen.value, typed.get(value.key)), `${what}: typed text went`).toBe(true)
      } else if (picking) {
        const { saved } = replaces.get(value.key)!
        expect(same(seen.value, saved), `${what}: a read changed what is shown`).toBe(true)
      } else if (open?.key !== value.key && newest !== undefined) {
        expect(seen.value, `${what}: not the newest read`).toEqual(newest)
      }
      if (newest !== undefined && !picking) {
        const mayReplace =
          same(replaces.get(value.key)?.saved, newest) ||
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
              const was = value.read(before)
              if (!same(was, value.read(reply))) {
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
      replace(open!.key, open!.value)
      settled()
    },
  }

  /** Runs one save to its end, and notes what it showed about the value sent. */
  async function finish(
    value: SavedValue<unknown>,
    sent: unknown,
    save: () => Promise<CaptureSnapshotDto | false | null>,
  ) {
    const { key } = value
    const answer = save()
    sending = answer
    const outcome = await answer
    sending = null
    if (outcome !== null) {
      settled()
    }
    if (outcome && BigInt(outcome.revision) > replaces.get(key)!.at) {
      replace(key, sent, outcome.revision)
    }
    // What was sent is known to have been saved, whatever was saved since.
    const landed = outcome || (outcome === false && same(replaces.get(key)!.saved, sent))
    if (landed && !ownText.has(key) && same(typed.get(key), sent)) {
      forgetTyped(key)
    }
    noteSaved(edits.latest()!)
  }

  /** Typing or picking in a field that holds nothing of the operator's starts from what it shows. */
  function starts(value: SavedValue<unknown>) {
    const { key } = value
    if (!typed.has(key) && !tokens.has(key) && open?.key !== key) {
      replace(key, view(value).saved)
    }
  }

  function dropped(key: string) {
    if (open?.key !== key) {
      forgetTyped(key)
      const late = tokens.get(key) ?? []
      stale.push(...late.map((token) => [key, token] as const))
      tokens.delete(key)
    }
  }

  function readNow() {
    reads.push(server.read())
    edits.read(server.read())
    noteSaved(edits.latest()!)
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
          const asSaved = value.text(now.saved)
          const text = pick([
            asSaved,
            `${asSaved} `,
            `${asSaved} `,
            ...[1, 2, 3].map(() => pick(TEXTS)),
          ])
          const newest = value.read(edits.latest()!)
          starts(value)
          edits.type(value, text, now.saved)
          expect(view(value).text).toBe(text)
          ownText.delete(value.key)
          if (value.text(view(value).value) !== text) {
            ownText.add(value.key)
          }
          typed.set(value.key, text === value.text(newest) ? newest : view(value).value)
          noteSaved(edits.latest()!)
        },
      },
      leave: {
        when: () => true,
        do: () => {
          edits.leave(value.key)
          ownText.delete(value.key)
          noteSaved(edits.latest()!)
        },
      },
      // Two pickers of one form can each be reading a record.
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
          const waiting = tokens.get(value.key)!
          const token = pick(waiting)
          const left = waiting.filter((other) => other !== token)
          const found = random() < 0.7 ? value.parse(pick(TEXTS)) : undefined
          if (left.length > 0) {
            tokens.set(value.key, left)
          } else {
            tokens.delete(value.key)
          }

          const give = (was: unknown) => {
            expect(was, 'given from what its form shows').toEqual(now.value)
            return found
          }

          edits.picked(value, token, found === undefined ? undefined : give)
          if (found !== undefined) {
            forgetTyped(value.key)
            typed.set(value.key, found)
          }
          noteSaved(edits.latest()!)
          stale.push([value.key, token])
        },
      },
      overtaken: {
        when: () => stale.length > 0,
        do: () => {
          const [key, token] = pick(stale)
          const from = VALUES.find((other) => other.key === key)!
          edits.picked(from, token, () => expect.fail('a read that ended was taken'))
        },
      },
      save: {
        when: () => now.canSave && sending === null,
        do: async () => {
          expect(now.standing).toBe('edited')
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
            replace(value.key, now.saved)
          }
        },
      },
      take: {
        when: () => now.standing === 'clash',
        do: () => {
          edits.discard(value.key)
          dropped(value.key)
        },
      },
      discard: {
        when: () => edits.unsaved(value.key),
        do: () => {
          edits.discard(value.key)
          dropped(value.key)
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
          // A saved tag can hold a comma, which typed text can't say.
          const next =
            value.label === 'Tags' && random() < 0.3 ? ['Bag, Box'] : value.parse(pick(TEXTS))
          if (!same(next, value.read(server.read()))) {
            server.other(value, next)
            // The page is told of most changes at once.
            if (random() < 0.7) {
              readNow()
            }
          }
        },
      },
      // Another client makes the same edit.
      same: {
        when: () =>
          server.hasPart() &&
          typed.has(value.key) &&
          !same(typed.get(value.key), value.read(server.read())),
        do: () => server.other(value, typed.get(value.key)),
      },
      unrelated: { when: () => true, do: server.unrelated },
      takePart: { when: server.hasPart, do: server.takePart },
      givePart: { when: () => !server.hasPart(), do: server.givePart },
      readNow: {
        when: () => true,
        do: () => {
          readNow()
          const shows = now.sending === 'unknown' && same(open?.value, value.read(edits.latest()!))
          expect(shows && view(value).sending, 'a read answers a lost save').toBeFalsy()
        },
      },
      readLate: { when: () => true, do: () => edits.read(pick(reads)) },
    }
  }

  async function step(prefix = '') {
    // Most events meet a value being saved or typed in, where the order matters most.
    const saving = VALUES.find(({ key }) => key === open?.key)
    const typing = VALUES.find(({ key }) => ownText.has(key))
    const value = [saving, typing, most].find((near) => near && random() < 0.5) ?? pick(VALUES)
    const possible = Object.entries(events(value)).filter(([, { when }]) => when())
    // A save needs several events before it, so it is taken more often than chance would. So are
    // typing on and another client's save, where a field shows text of its own.
    const sends = possible.filter(([event]) => ['save', 'again', 'keep'].includes(event))
    const meets = possible.filter(
      ([event]) => value === typing && ['type', 'other'].includes(event),
    )
    const often = [sends, meets].find((some) => some.length > 0 && random() < 0.4)
    const [name, { do: take }] = pick(often ?? possible)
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
      for (const token of tokens.get(value.key) ?? []) {
        edits.picked(value, token)
      }
      tokens.delete(value.key)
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
        replace(value.key, view(value).saved)
      }
      if (edits.unsaved(value.key)) {
        const mine = view(value).value
        open = { key: value.key, value: mine }
        await finish(value, mine, () => edits.save(value, sender))
        expect(value.read(server.read())).toEqual(mine)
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
        ...['again', 'discard', 'end', 'givePart', 'keep', 'leave', 'load', 'other', 'overtaken'],
        ...['pick', 'picked', 'readLate', 'readNow', 'same', 'save', 'take', 'takePart', 'type'],
        'unrelated',
      ].sort(),
    )
  }
  executed.report()
})
