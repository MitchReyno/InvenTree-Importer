import {
  emptySettingsIntent,
  settingsAfter,
  settingsEdit,
  type BatchSettingsState,
  type CaptureReferenceDraftDto,
} from '@invimport/contracts'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { expect, it } from 'vitest'
import {
  SETTINGS_UNITS,
  afterChange,
  afterSave,
  mergeSaved,
  readyToSend,
  withLogo,
  withPermissionsEnded,
  type Held,
  type SettingsDraft,
} from './settings-merge'

/*
 * One form and another client change a title and a new supplier with its logo, in random orders.
 * The server here refuses an older batch revision, as `lockCaptureForInputs` does
 * (`intake-server/src/db/authority.ts`), then applies `settingsAfter`, as
 * `applyBatchSettingsChange` does (`intake-server/src/capture/capture.service.ts`).
 */

const COMPANY = '60000000-0000-4000-8000-000000000006'
const LOGO_VERSION = '70000000-0000-4000-8000-000000000007'

type Company = Extract<CaptureReferenceDraftDto, { kind: 'company' }>['value']
type Field = 'title' | 'choice' | 'name' | 'description' | 'logo'
type Fields = Record<Field, string>

const STEPS = 40
const WEIGHTS = [0, 1, 1, 2, 5]
/** Every other seed opens with Keep allowing a logo that waits. In half of those others then stop. */
const OPENING = ['type a title', 'their logo', 'choose a logo', 'send', 'land', 'keep']

const FIELDS: readonly Field[] = ['title', 'choice', 'name', 'description', 'logo']
const SUPPLIER = FIELDS.filter((field) => field !== 'title')

function generator(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const logoOf = (id: string) => ({ evidence_id: id, version_id: LOGO_VERSION })

const companyOf = ({ drafts }: BatchSettingsState) =>
  drafts.find(({ draft_id }) => draft_id === COMPANY)?.value as Company | undefined

const fieldsOf = (held: BatchSettingsState): Fields => ({
  title: held.settings.title,
  choice: JSON.stringify(held.settings.supplier),
  name: companyOf(held)?.name ?? '',
  description: companyOf(held)?.description ?? '',
  logo: companyOf(held)?.logo?.evidence_id ?? '',
})

const withCompany = <State extends BatchSettingsState>(held: State, change: Partial<Company>) => ({
  ...held,
  drafts: held.drafts.map((draft) => ({ ...draft, value: { ...draft.value, ...change } })),
})

const withSettings = <State extends BatchSettingsState>(
  held: State,
  settings: Partial<State['settings']>,
) => ({ ...held, settings: { ...held.settings, ...settings } })

const { order, supplier: NO_CHOICE } = emptySettingsIntent()
const CHOSEN = { absent: false, selection: { mode: 'draft' as const, draft_id: COMPANY } }

const START = {
  settings: {
    title: 'Title',
    default_location: { mode: 'unset' },
    supplier: CHOSEN,
    order_number: order.reference,
    purchase_date: order.purchase_date,
    shared_tags: [],
    auto_tags: false,
    purchase_order: null,
    batch_note: null,
    order_note: null,
  },
  drafts: [
    {
      draft_id: COMPANY,
      kind: 'company',
      value: { name: 'Rockby', description: '', also_manufacturer: false, logo: null },
    },
  ],
  instructions: '',
} as Held

type Sent = {
  change: NonNullable<ReturnType<typeof settingsEdit>>
  revision: number
  /** What the form could replace when this was sent, and what was typed by then. */
  seen: Fields
  allowed: Partial<Fields>
  typed: Partial<Fields>
  saved?: Held
}

function run(seed: number, steps: number, alone: boolean) {
  const random = generator(seed)

  const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)]

  let saved = START
  let revision = 1
  let draft: SettingsDraft = { values: START, base: START, kept: {}, logoFor: null }
  let loaded = 1
  let sent: Sent | null = null
  let conflict = false
  let count = 0
  // The model: what each field was typed over, what Keep allowed it to replace, and what was typed.
  const seen = fieldsOf(START)
  let allowed: Partial<Fields> = {}
  const typed: Partial<Fields> = {}
  const trace: string[] = []
  const counts = { kept: 0, refused: 0, saved: 0, logos: 0, asked: 0 }

  const unsaved = () => draft.logoFor !== null || settingsEdit(draft.base, draft.values) !== null

  /** A field nobody typed in shows what is saved, and that is what the operator sees. */
  const look = () => {
    const shown = fieldsOf(draft.values)
    FIELDS.filter((field) => typed[field] === undefined)
      // While a logo waits, the one shown may be another client's that Keep allowed it over.
      .filter((field) => field !== 'logo' || draft.logoFor === null)
      .forEach((field) => {
        seen[field] = shown[field]
      })
  }

  function change(values: Held, field: Field) {
    draft = afterChange({ ...draft, values })
    const unit = field === 'title' ? [field] : SUPPLIER
    unit.forEach((each) => delete allowed[each])
  }

  const withField = (field: Field, value: string) => {
    if (field === 'title') {
      return withSettings(draft.values, { title: value })
    }
    return withCompany(draft.values, { [field]: value })
  }

  const named = () => draft.values.settings.supplier.selection.mode === 'draft'

  function checkSaved({ seen: over, allowed: kept, typed: given }: Sent, before: Fields) {
    const after = fieldsOf(saved)
    for (const field of FIELDS.filter((each) => before[each] !== after[each])) {
      expect([field, over[field], kept[field]]).toContain(before[field])
      expect([field, given[field] !== undefined || kept[field] !== undefined]).toEqual([
        field,
        true,
      ])
    }
  }

  function type(field: 'title' | 'name' | 'description') {
    count += 1
    const value = `${field} ${count}`
    typed[field] = value
    change(withField(field, value), field)
  }

  const mine: Record<string, () => void> = {
    'type a title': () => type('title'),
    'type a name': () => named() && type('name'),
    'type a description': () => named() && type('description'),
    'put back'() {
      const field = pick((['title', 'name', 'description'] as const).filter((each) => typed[each]))
      if (field && !sent && (field === 'title' || named())) {
        delete typed[field]
        change(withField(field, seen[field]), field)
      }
    },
    'remove the logo'() {
      if (named() && !draft.logoFor && !sent && fieldsOf(draft.values).logo) {
        // Without one to begin with, this puts it back.
        if (seen.logo) {
          typed.logo = ''
        } else {
          delete typed.logo
        }
        change(withCompany(draft.values, { logo: null }), 'logo')
      }
    },
    'choose a logo'() {
      if (named()) {
        draft = { ...draft, logoFor: COMPANY }
      }
    },
    uploaded() {
      if (draft.logoFor && !sent && !conflict) {
        count += 1
        typed.logo = `logo ${count}`
        draft = withLogo(draft, COMPANY, logoOf(typed.logo))
        counts.logos += 1
      }
    },
    'upload refused'() {
      if (draft.logoFor && !sent && !conflict) {
        draft = afterChange({ ...draft, logoFor: null })
      }
    },
    send() {
      const edit = settingsEdit(draft.base, readyToSend(draft))
      if (edit && !sent && !conflict) {
        sent = {
          change: edit,
          revision: loaded,
          seen: { ...seen },
          allowed: { ...allowed },
          typed: { ...typed },
        }
      }
    },
    land() {
      if (!sent || sent.saved) {
        return
      }
      const next = settingsAfter(saved, sent.change)
      if (sent.revision !== revision || 'changed' in next) {
        sent = null
        conflict = true
        counts.refused += 1
        counts.asked += Number('changed' in next)
        return
      }
      const before = fieldsOf(saved)
      saved = { ...next, instructions: '' }
      revision += 1
      checkSaved(sent, before)
      sent.saved = saved
      sent.revision = revision
      counts.saved += 1
    },
    answer() {
      if (!sent?.saved) {
        return
      }
      const { change: edit, saved: answer } = sent
      draft = afterSave(draft, edit, answer)
      loaded = sent.revision
      const now = fieldsOf(answer)
      const units = [
        ...(edit.settings.title ? ['title'] : []),
        ...(edit.drafts.length ? SUPPLIER : []),
      ]
      for (const field of units as Field[]) {
        seen[field] = now[field]
        delete allowed[field]
        if (typed[field] === now[field]) {
          delete typed[field]
        }
      }
      sent = null
    },
    keep() {
      if (!conflict) {
        return
      }
      const merged = mergeSaved(withPermissionsEnded(draft), saved, {
        units: SETTINGS_UNITS,
        permitted: new Set(SETTINGS_UNITS),
      })
      draft = merged.draft
      loaded = revision
      conflict = false
      const now = fieldsOf(saved)
      // Both sides made the same change, so nothing of it is left to save.
      FIELDS.filter((field) => typed[field] === now[field]).forEach((field) => {
        seen[field] = now[field]
        delete typed[field]
      })
      allowed = merged.conflicts.includes('title') ? { title: now.title } : {}
      if (merged.conflicts.includes('supplier')) {
        SUPPLIER.forEach((field) => {
          allowed[field] = now[field]
        })
      }
      counts.kept += merged.conflicts.length
    },
    follow() {
      if (!sent && !unsaved()) {
        draft = mergeSaved(draft, saved, { units: SETTINGS_UNITS, permitted: new Set() }).draft
        loaded = revision
        conflict = false
        allowed = {}
      }
    },
  }

  const save = (next: Held) => {
    saved = next
    revision += 1
  }

  const theirs: Record<string, () => void> = {
    'their title': () => save(withSettings(saved, { title: `Their title ${revision}` })),
    'their name': () => save(withCompany(saved, { name: `Their name ${revision}` })),
    'their description': () => save(withCompany(saved, { description: `Theirs ${revision}` })),
    'their logo': () => save(withCompany(saved, { logo: logoOf(`their logo ${revision}`) })),
    'their choice': () =>
      save(
        companyOf(saved)
          ? { ...withSettings(saved, { supplier: NO_CHOICE }), drafts: [] }
          : { ...withSettings(saved, { supplier: CHOSEN }), drafts: START.drafts },
      ),
  }
  // Each seed favours some events, so that ones which are rarely close together often are.
  const quiet = alone || seed % 4 === 0
  const names = Object.keys(quiet ? mine : { ...mine, ...theirs }).flatMap((name) =>
    Array.from({ length: pick(WEIGHTS) }, () => name),
  )

  function step(name: string) {
    trace.push(name)
    ;(mine[name] ?? theirs[name])()
    look()
    const shown = fieldsOf(draft.values)
    for (const field of FIELDS.filter((each) => typed[each] !== undefined)) {
      expect([field, shown[field]]).toEqual([field, typed[field]])
    }
    expect(alone && conflict).toBe(false)
  }

  try {
    if (!alone && seed % 2 === 0) {
      OPENING.forEach(step)
    }
    for (let at = 0; at < steps; at += 1) {
      step(pick(names) ?? 'type a title')
    }
    for (let round = 0; round < 3; round += 1) {
      ;['land', 'answer', 'keep', 'uploaded', 'send', 'land', 'answer', 'follow'].forEach(step)
    }
    expect(unsaved()).toBe(false)
    expect(draft.kept).toEqual({})
    expect(fieldsOf(draft.values)).toEqual(fieldsOf(saved))
  } catch (error) {
    throw new Error(`Seed ${seed} failed after [${trace.join(', ')}]`, { cause: error })
  }
  return counts
}

const HARNESS = 'frontend/settings-merge-order'
/** From here, CI's count reaches each fault found in review when it is put back. */
const FIRST_SEED = 13281

it('the form never replaces what the operator didn’t see or allow, in any order', () => {
  const executed = executedTuples(HARNESS, 'two-clients')
  const total = { kept: 0, refused: 0, saved: 0, logos: 0, asked: 0 }
  try {
    for (let at = 0; at < runs(HARNESS); at += 1) {
      const seed = FIRST_SEED + at
      executed.add(seed, STEPS)
      const counts = run(seed, STEPS, false)
      for (const name of Object.keys(total) as (keyof typeof total)[]) {
        total[name] += counts[name]
      }
    }
  } finally {
    executed.report()
  }
  if (fullCorpus()) {
    expect(Object.values(total).every((count) => count > 100)).toBe(true)
  }
})

it('the form is never refused by its own saves, in any order', () => {
  const executed = executedTuples(HARNESS, 'alone')
  try {
    for (let seed = 1; seed <= runs(HARNESS) / 4; seed += 1) {
      executed.add(seed, STEPS)
      expect(run(seed, STEPS, true).refused).toBe(0)
    }
  } finally {
    executed.report()
  }
})
