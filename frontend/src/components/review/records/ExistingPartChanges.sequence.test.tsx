import { act, cleanup, fireEvent } from '@testing-library/react'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { expect, test } from 'vitest'
import type { BatchRecordDto, ExistingPartHoldingsDto } from '@invimport/contracts'
import {
  LOT_1,
  LOT_2,
  YAGEO,
  confirmedTolerance,
  dirtyReports,
  holdings,
  makerPart,
  partBatch,
  partRecord,
  tolerance,
  unreadHoldings,
  type PartChange,
} from '#/test/existing-part'
import { render } from '#/test/render'
import { SavingContext } from '#/context'
import { RecordDetail } from './RecordDetail'
import type { RecordSave } from './draft'

/*
 * Checked over random sequences of typing, confirming, clearing and discarding; reads of InvenTree
 * that say more or less; Research proposing and withdrawing values; Match dropping, restoring and changing the lots' Part; and another tab's
 * confirms and clears, any of which may land while a save's reply is still to come:
 *
 * 1. Until a change is saved or discarded, its editor is on screen with what was typed, for the lot
 *    and Part it was typed for. An editor with nothing unsaved shows what is confirmed.
 * 2. Leaving the page is guarded for exactly that long.
 * 3. What the page says of a lot Records no longer decides for names no lot it does decide for.
 * 4. Nothing is sent for a Part or lot Match doesn't decide for now, or over a value other than the
 *    one a read since Match's decision showed.
 *
 * The server withholds the target and changes of a lot with no decision in force (`existingOf` in
 * contracts), gives each list whole, cut short or null (`partHoldingsReader`, intake-server
 * `records/holdings.ts`), refuses an edit made from another confirmation than the one it holds
 * (`requireFillBase`, `capture/capture.service.ts`), and keeps confirmations by lot and Part.
 */

const generator = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const STEPS = 40
/** Picked more often, since a confirm needs a whole choice, a good read and a decision at once. */
const LIKELY = [
  'type a value',
  'use Research’s part',
  'confirm a value',
  'confirm a part',
  'the reply comes',
  'Match decides',
]
const ANSWERS = Array.from({ length: 5 }, () => ['keep mine', 'take theirs']).flat()
const PARTS = { '144': 'RES-0144', '200': 'RES-0200' } as const
type PartPk = keyof typeof PARTS

const LOTS = [LOT_1, LOT_2]
const FIELDS = { 'New value for Tolerance': 'value', MPN: 'maker', SKU: 'supplier' } as const

/** What a lot confirmed on a Part. */
type Confirmed = { value?: { text: string; over: string }; maker?: string }

const many = Array.from({ length: 100 }, (_, index) => ({
  row_pk: String(8000 + index),
  company_pk: '700',
  company: 'Acme',
  number: `A-${index}`,
}))

const READS = {
  good: {},
  unavailable: unreadHoldings('unavailable'),
  'not found': unreadHoldings('not_found'),
  'null lists': { parameters: null, manufacturer_parts: null, supplier_parts: null },
  'over-limit makers': { manufacturer_parts: { rows: many, complete: false } },
  'not purchaseable': { purchaseable: false, manufacturer_parts: null, supplier_parts: null },
  locked: { locked: true },
  'no such parameter': { parameters: { rows: [], complete: true } },
} satisfies Record<string, Partial<ExistingPartHoldingsDto>>

type Read = keyof typeof READS | 'failed'
const READ_KINDS = [...Object.keys(READS), 'failed', 'good', 'good'] as Read[]

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))

type Shown = { key: string; input: HTMLInputElement; editor: HTMLElement }

const labelOf = (lot: string): string => (lot === LOT_1 ? 'Lot 1' : 'Lot 2')

/** Each editor on screen, by the Part, lot and field it is for. */
function editors(target: PartPk, members: readonly string[]): Shown[] {
  return [...document.querySelectorAll('input')].flatMap((input) => {
    const field = FIELDS[input.labels?.[0]?.textContent as keyof typeof FIELDS]
    if (!field) {
      return []
    }
    const group = input.closest('[role=group][aria-label^="Lot "]')?.getAttribute('aria-label')
    // Only a record's one lot goes unnamed, and only while nothing else is shown.
    const [lot, name] = (group ?? labelOf(members[0])).split(' · ')
    const part = Object.entries(PARTS).find(([, value]) => value === name)?.[0] ?? target
    return [{ key: `${part}:${lot}:${field}`, input, editor: input.parentElement! }]
  })
}

async function run(seed: number, reached: Set<string>) {
  const random = generator(seed)

  const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)]

  const log: string[] = []
  const guard = dirtyReports()
  const store = new Map<string, Confirmed>()
  /** What was typed and neither saved nor discarded, by editor. */
  const drafts = new Map<string, { text: string }>()
  /**
   * Saves not read back yet. `useFieldDraft` shows one until it reads something other than what it
   * was saved over, so it misses another tab putting that back first.
   */
  const unread = new Map<string, { text: string; over: string }>()
  const problems: string[] = []
  let target: PartPk = '144'
  /** The record's lots, and those of them Match has decided for. */
  let members: readonly string[] = LOTS
  let decided: readonly string[] = LOTS
  // Whether Research proposes the new value and the manufacturer part.
  let proposes = true
  let held = '5%'
  let kind: Read = 'good'
  // InvenTree's value as last read for the decision in force.
  let shownHeld: string | null = null
  let count = 0
  let reply: { key: string; sent?: { text: string }; land: () => void } | null = null

  const confirmed = (part: string, lot: string) => store.get(`${part}:${labelOf(lot)}`) ?? {}

  function changesOf(lot: string): PartChange[] {
    const { value, maker } = confirmed(target, lot)
    const owner = { lot_id: lot, part_pk: target }
    const changes = [
      value
        ? confirmedTolerance(value.over, {
            ...owner,
            confirmed: {
              value: value.text,
              source: { kind: 'operator' },
              expected: { row_pk: '3001', data: value.over },
            },
          })
        : tolerance(owner),
      maker
        ? makerPart({ ...owner, state: 'ready', chosen: { company: YAGEO, number: maker } })
        : makerPart(owner),
    ]
    return changes.filter((change) => proposes || change.state === 'ready')
  }

  const recordNow = () =>
    partRecord(decided.flatMap(changesOf), {
      mapped: { model: 'part', pk: target },
      lot_ids: [...members],
      match_target: decided.length
        ? { decision: 'add_stock', part_pk: target, name: PARTS[target], lot_ids: [...decided] }
        : undefined,
    })

  async function readPart(_: string, part: string) {
    if (kind === 'failed') {
      throw new Error('unreachable')
    }
    shownHeld = held
    const [first, ...others] = holdings().parameters!.rows
    const parameters = { rows: [{ ...first, data: held }, ...others], complete: true }
    return { ...holdings({ parameters, ...READS[kind] }), part_pk: part }
  }

  const save: RecordSave = async (change) => {
    if (change.kind !== 'confirm_fill' && change.kind !== 'confirm_company_part') {
      throw new Error(`unexpected ${change.kind}`)
    }
    if (change.part_pk !== target || !decided.includes(change.lot_id)) {
      problems.push(`sent for Part ${change.part_pk}, ${labelOf(change.lot_id)}`)
    }
    const owner = `${change.part_pk}:${labelOf(change.lot_id)}`
    const now = store.get(owner) ?? {}
    const parameter = change.kind === 'confirm_fill'
    const key = `${owner}:${parameter ? 'value' : 'maker'}`
    const base = parameter ? change.base : change.base?.number
    if ((base ?? null) !== ((parameter ? now.value?.text : now.maker) ?? null)) {
      reached.add('refused')
      return false
    }
    if (parameter) {
      if (change.value !== null && change.expected?.data !== shownHeld) {
        problems.push(`confirmed over ${change.expected?.data}, but ${shownHeld} was read`)
      }
      const value =
        change.value === null ? undefined : { text: change.value, over: change.expected!.data }
      store.set(owner, { ...now, value })
    } else {
      store.set(owner, { ...now, maker: change.choice?.number })
    }
    const text = parameter ? change.value : change.choice?.number
    if (text) {
      unread.set(key, { text, over: base ?? '' })
    }
    reached.add('saved')
    const sent = drafts.get(key)
    if (random() < 0.5) {
      await new Promise<void>((resolve) => {
        reply = { key, sent, land: resolve }
      })
    }
    // Its editor may have closed since, and another been typed in.
    if (drafts.get(key) === sent) {
      drafts.delete(key)
    }
    return true
  }

  // One save at a time, as `RecordsStage` allows.
  let saving = false

  const setSaving = (next: boolean) => {
    saving = next
  }

  const page = (record: BatchRecordDto) => (
    <SavingContext.Provider value={{ saving, setSaving }}>
      <RecordDetail
        batch={partBatch}
        record={record}
        readPart={readPart}
        save={save}
        disabled={false}
        reportFor={guard.reportFor}
      />
    </SavingContext.Provider>
  )

  const view = render(page(recordNow()))

  /** What the editor shows with nothing unsaved. */
  function savedFor(key: string) {
    const [part, lot, field] = key.split(':')
    const now = store.get(`${part}:${lot}`)
    return (field === 'value' ? now?.value?.text : field === 'maker' ? now?.maker : '') ?? ''
  }

  function type(field: string) {
    const at = pick(
      editors(target, members).filter((item) => item.key.endsWith(field) && !item.input.disabled),
    )
    if (at) {
      count += 1
      drafts.set(at.key, { text: `n${count}` })
      fireEvent.change(at.input, { target: { value: `n${count}` } })
    }
    return at !== undefined
  }

  /** Presses one of the buttons by that name, first noting what it does to its editor's draft. */
  async function press(name: RegExp, note?: (key: string) => void) {
    const buttons = editors(target, members).flatMap(({ key, editor }) =>
      [...editor.querySelectorAll('button')]
        .filter((item) => !item.disabled && name.test(item.textContent))
        .map((button) => ({ key, button })),
    )
    const at = pick(buttons)
    if (!at) {
      return false
    }
    note?.(at.key)
    fireEvent.click(at.button)
    await settle()
    return true
  }

  const drop = (key: string) => void drafts.delete(key)

  async function readAgain() {
    const button = [...document.querySelectorAll('button')].find(
      (item) => item.textContent === 'Read InvenTree again' && !item.disabled,
    )
    if (button) {
      fireEvent.click(button)
      await settle()
    }
    return button !== undefined
  }

  const events: Record<string, () => Promise<boolean> | boolean> = {
    'type a value': () => type('value'),
    'type an MPN': () => type('maker'),
    'type an SKU': () => type('supplier'),
    'use Research’s part': () =>
      press(/^Use Research’s part$/, (key) =>
        savedFor(key) === 'RC0603' ? drop(key) : drafts.set(key, { text: 'RC0603' }),
      ),
    'confirm a value': () => press(/^Confirm Tolerance$/),
    'confirm a part': () => press(/^(Add|Save) manufacturer part$/),
    clear: () => press(/^Clear /),
    discard: () => press(/^Discard /, drop),
    'keep mine': () => press(/^Keep /),
    'take theirs': () => press(/^(Take|Use) (the|their|current|saved)/, drop),
    'read InvenTree': () => {
      kind = pick(READ_KINDS)
      log.push(kind)
      return readAgain()
    },
    'InvenTree moves': () => {
      held = pick(['5%', '10%', '20%'])
      kind = 'good'
      return readAgain()
    },
    'Match looks again': () => {
      decided = decided.filter(() => random() < 0.4)
      return true
    },
    'Match decides': () => {
      decided = members
      return true
    },
    // `bindTarget` (intake-server `match/answers.service.ts`) moves a lot, and its peers keep theirs.
    'a lot leaves': () => {
      if (members.length < 2) {
        return false
      }
      members = [pick(LOTS)]
      decided = decided.filter((lot) => members.includes(lot))
      return true
    },
    'a lot returns': () => {
      members = LOTS
      return true
    },
    'Research runs again': () => {
      proposes = !proposes
      return true
    },
    'the Part changes': () => {
      target = target === '144' ? '200' : '144'
      decided = members
      return true
    },
    'another tab confirms': () => {
      count += 1
      store.set(`${target}:${labelOf(pick(LOTS))}`, {
        value: { text: `t${count}`, over: held },
        maker: `T${count}`,
      })
      return true
    },
    'another tab clears': () => {
      const confirmed = LOTS.map((lot) => `${target}:${labelOf(lot)}`).filter((key) =>
        store.has(key),
      )
      return confirmed.length > 0 && store.delete(pick(confirmed))
    },
    'the reply comes': async () => {
      const waiting = reply
      reply = null
      waiting?.land()
      await settle()
      return waiting !== null
    },
  }

  function check() {
    const on = editors(target, members)
    for (const away of document.querySelectorAll('[role=status] > *')) {
      const text = away.textContent
      if (/no Match decision|no longer uses/.test(text)) {
        const [first, ...rest] = text.split('. ')
        const about: string[] = first.match(/Lot \d/g) ?? []
        const others: string[] = rest.join().match(/Lot \d/g) ?? []
        const named = first.includes(PARTS[target]) ? about : []
        expect(about.length, text).toBeGreaterThan(0)
        expect(
          named.filter((lot) => decided.map(labelOf).includes(lot)),
          text,
        ).toEqual([])
        expect(
          others.filter((lot) => !about.includes(lot)),
          text,
        ).toEqual([])
        expect(text).not.toContain('this lot')
        reached.add('spoken of')
      }
    }
    for (const group of document.querySelectorAll('[role=group][aria-label^="Lot "]')) {
      // A lot headed without its Part is the record's own, under a heading that names its Part.
      if (!group.getAttribute('aria-label')!.includes(' · ')) {
        const section = group.closest('section')?.getAttribute('aria-label')
        expect(section, 'the heading over a lot').toBe(`Changes to ${PARTS[target]}`)
      }
    }
    // Its editor may take the saved record or the reply first, so it is either way until then.
    const waiting = reply && drafts.get(reply.key) === reply.sent ? reply.key : undefined
    expect(problems).toEqual([])
    for (const [key, { text }] of drafts) {
      if (key !== waiting) {
        expect(on.find((item) => item.key === key)?.input.value, key).toBe(text)
      }
    }
    for (const { key, input } of on) {
      const saved = unread.get(key)
      const now = savedFor(key)
      const read = key.startsWith(target) && decided.some((lot) => key.includes(labelOf(lot)))
      if (saved && read && (now === saved.text || (key !== waiting && now !== saved.over))) {
        unread.delete(key)
      }
      if (!drafts.has(key) && !(now === saved?.over && input.value === saved.text)) {
        expect(input.value, `${key}, with nothing unsaved`).toBe(savedFor(key))
      }
    }
    if (!waiting || !drafts.has(waiting) || drafts.size > 1) {
      expect(guard.guarded(), 'guarded').toBe(drafts.size > 0)
    }
    const kept = on.some(({ key, input }) => drafts.has(key) && input.disabled)
    reached.add(kept ? 'kept while nothing can be sent' : 'open')
  }

  try {
    await settle()
    for (let step = 0; step < STEPS; step += 1) {
      // Another tab's change under a draft is rare, so it is answered often once one is on screen.
      const asked = document.querySelector('[aria-label$="changed since you started editing"]')
      const answers = asked ? ANSWERS : []
      const name = pick([...Object.keys(events), ...LIKELY, ...LIKELY, ...answers])
      const decision = `${target}:${decided.length > 0}`
      if (await events[name]()) {
        log.push(name)
        reached.add(name)
      }
      if (decision !== `${target}:${decided.length > 0}`) {
        shownHeld = null
      }
      view.rerender(page(recordNow()))
      await settle()
      check()
    }
  } catch (error) {
    throw new Error(`seed ${seed}: ${log.join(', ')}`, { cause: error })
  } finally {
    cleanup()
  }
  return Object.keys(events)
}

test('an unsaved change to an existing Part is shown and guarded until saved or discarded', async () => {
  const executed = executedTuples('frontend/existing-part-changes', 'default')
  const reached = new Set<string>()
  try {
    let events: string[] = []
    for (let seed = 1; seed <= runs('frontend/existing-part-changes'); seed += 1) {
      events = await run(seed, reached)
      executed.add(seed, STEPS)
    }
    if (fullCorpus()) {
      expect(
        [...events, 'saved', 'spoken of', 'kept while nothing can be sent'].filter(
          (name) => !reached.has(name),
        ),
        'never reached',
      ).toEqual([])
    }
  } finally {
    executed.report()
  }
}, 300_000)
