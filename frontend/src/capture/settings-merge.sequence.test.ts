import {
  draftsInUse,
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
  withLogo,
  withPermissionsEnded,
  type Held,
  type SettingsDraft,
} from './settings-merge'

/*
 * One form and another client change a title and a new supplier with its logo, in random orders.
 * The server here refuses an older batch revision, as `lockCaptureForEdit` does, then applies
 * `settingsAfter`, as `applyBatchSettingsChange` does (both in
 * `intake-server/src/capture/capture.service.ts`). It keeps a new supplier that a Part names, as
 * `applyDrafts` does (`intake-server/src/capture/settings-intent.service.ts`). An upload raises no
 * batch revision, as in `upload` (`intake-server/src/media/media.service.ts`).
 * The page's own rules are modelled too: one request at a time, and while a logo waits nothing
 * newer is followed and Keep isn't available.
 */

const COMPANY = '60000000-0000-4000-8000-000000000006'
const LOGO_VERSION = '70000000-0000-4000-8000-000000000007'

type Company = Extract<CaptureReferenceDraftDto, { kind: 'company' }>['value']
type Field = 'title' | 'choice' | 'name' | 'description' | 'logo'
type Fields = Record<Field, string>

const STEPS = 40
const WEIGHTS = [0, 1, 1, 2, 5]
/** Most seeds open with a conflict, and a logo chosen during it or right after Keep. */
const CONFLICT = ['type a description', 'their logo', 'their description', 'send', 'land']
const UPLOAD = ['choose a logo', 'start the upload']
const OPENINGS = [
  [],
  [...CONFLICT, ...UPLOAD, 'uploaded', 'keep'],
  [...CONFLICT, ...UPLOAD, 'upload lost', 'drop the logo', 'keep'],
  [...CONFLICT, 'keep', ...UPLOAD, 'uploaded', 'send', 'land'],
  // The form's base is then older than the batch, and only part of the supplier is saved.
  [...CONFLICT, 'keep', 'toggle No supplier', 'put back', 'send', 'type a name', 'land', 'answer'],
  // A kept choice of another supplier is undone before its save is answered.
  [
    'type a description',
    'pick another supplier',
    'their logo',
    'send',
    'land',
    'keep',
    'send',
    'pick the supplier again',
    'land',
    'answer',
  ],
  // Its save then names only the record, while another client's choice is saved.
  [
    'type a description',
    'their choice',
    'send',
    'land',
    'keep',
    'type a description',
    'send',
    'land',
    'answer',
  ],
]
/** From this one on a Part names the new supplier, as in about half of the rest. */
const PART_NAMES_IT = OPENINGS.length - 2

const FIELDS: readonly Field[] = ['title', 'choice', 'name', 'description', 'logo']
const FINISH = [
  'land',
  'answer',
  'start the upload',
  'retry the upload',
  'uploaded',
  'keep',
  'send',
  'land',
  'answer',
  'follow',
]
const SUPPLIER = FIELDS.filter((field) => field !== 'title')
const RECORD: readonly Field[] = SUPPLIER.filter((field) => field !== 'choice')

/** The events in which the operator picks another supplier, or takes back what they entered. */
const UNDOES = ['pick another supplier', 'put back', 'remove the logo']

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
const ANOTHER = {
  absent: false,
  selection: {
    mode: 'existing' as const,
    reference: {
      observation_id: '90000000-0000-4000-8000-000000000009',
      target_context_id: '90000000-0000-4000-8000-000000000010',
      model: 'company' as const,
      pk: '7',
    },
  },
}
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

  const partNames = seed % OPENINGS.length >= PART_NAMES_IT || random() < 0.5
  let saved = START
  let revision = 1
  let draft: SettingsDraft = { values: START, base: START, kept: {} }
  let loaded = 1
  let sent: Sent | null = null
  let conflict = false
  let upload: 'waiting' | 'sent' | 'lost' | null = null
  let count = 0
  // The model: what each field was typed over, what Keep allowed it to replace, and what was typed.
  const seen = fieldsOf(START)
  let allowed: Partial<Fields> = {}
  const typed: Partial<Fields> = {}
  const trace: string[] = []
  const counts = { kept: 0, refused: 0, saved: 0, logos: 0, asked: 0, dropped: 0 }

  const names = ({ settings }: BatchSettingsState) => draftsInUse(settings).has(COMPANY)

  const named = () => names(draft.values)

  /** What the page would send. It leaves out a record that no setting uses. */
  const edit = () => {
    const used = draftsInUse(draft.values.settings)
    const drafts = draft.values.drafts.filter(({ draft_id: id }) => used.has(id))
    return settingsEdit(draft.base, { ...draft.values, drafts })
  }

  const unsaved = () => upload !== null || edit() !== null

  /** One request goes at a time, and one without an answer holds the next back. */
  const busy = () => sent !== null || upload === 'sent' || upload === 'lost'

  /** A field nobody typed in shows what is saved, and that is what the operator sees. */
  const look = () => {
    const shown = fieldsOf(draft.values)
    FIELDS.filter((field) => typed[field] === undefined).forEach((field) => {
      seen[field] = shown[field]
    })
  }

  function change(values: Held, field: Field) {
    const was = fieldsOf(draft.values)
    const given = fieldsOf(values)
    draft = afterChange({ ...draft, values })
    // Put back while its save is on its way, a kept draft is an edit to what Keep replaced.
    if (sent) {
      const now = fieldsOf(draft.values)
      FIELDS.filter((each) => now[each] !== was[each]).forEach((each) => {
        typed[each] = now[each]
        if (now[each] !== given[each]) {
          seen[each] = now[each]
        }
      })
    }
    const unit = field === 'title' ? [field] : SUPPLIER
    unit.forEach((each) => delete allowed[each])
  }

  /** What was turned back while a save was on its way is a put-back once that has its answer. */
  const settle = () =>
    FIELDS.filter((field) => typed[field] === seen[field]).forEach((field) => {
      delete typed[field]
    })

  const withField = (field: Field, value: string) => {
    if (field === 'title') {
      return withSettings(draft.values, { title: value })
    }
    return withCompany(draft.values, { [field]: value })
  }

  function checkSaved({ seen: over, allowed: kept, typed: given }: Sent, before: Fields) {
    const after = fieldsOf(saved)
    for (const field of FIELDS.filter((each) => before[each] !== after[each])) {
      // A supplier brought back comes whole, and replaces only the choice.
      const inRecord = RECORD.includes(field)
      if (inRecord && !before.name) {
        continue
      }
      expect([field, over[field], kept[field]]).toContain(before[field])
      const dropped = inRecord && !after.name
      expect([field, dropped || given[field] !== undefined || kept[field] !== undefined]).toEqual([
        field,
        true,
      ])
    }
  }

  /** Changes the supplier's choice, which is a put-back when that is what it was. */
  function choose(supplier: Held['settings']['supplier']) {
    const next = withSettings(draft.values, { supplier })
    const { choice } = fieldsOf(next)
    if (!sent && choice === seen.choice) {
      delete typed.choice
    } else {
      typed.choice = choice
    }
    change(next, 'choice')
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
    'toggle No supplier'() {
      const { supplier } = draft.values.settings
      if (named()) {
        choose({ ...supplier, absent: !supplier.absent })
      }
    },
    'pick another supplier'() {
      if (named()) {
        choose(ANOTHER)
      }
    },
    'pick the supplier again'() {
      if (!named() && companyOf(draft.values)) {
        choose(CHOSEN)
      }
    },
    'remove the logo'() {
      if (named() && !upload && !sent && fieldsOf(draft.values).logo) {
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
      if (named() && !upload) {
        upload = 'waiting'
      }
    },
    // It goes during a conflict too, as it replaces nothing.
    'start the upload'() {
      if (upload === 'waiting' && !busy()) {
        upload = 'sent'
      }
    },
    uploaded() {
      if (upload === 'sent') {
        upload = null
        if (companyOf(draft.values)) {
          count += 1
          typed.logo = `logo ${count}`
          draft = withLogo(draft, COMPANY, logoOf(typed.logo))
          SUPPLIER.forEach((field) => delete allowed[field])
          counts.logos += 1
        }
      }
    },
    'upload refused'() {
      upload = upload === 'sent' ? null : upload
    },
    // The client's deadline ends one that hangs, so it is one whose answer was lost.
    'upload lost'() {
      upload = upload === 'sent' ? 'lost' : upload
    },
    'retry the upload'() {
      upload = upload === 'lost' ? 'sent' : upload
    },
    'drop the logo'() {
      if (upload === 'lost' || upload === 'waiting') {
        upload = null
        counts.dropped += 1
      }
    },
    send() {
      const change = edit()
      if (change && !busy() && !conflict) {
        sent = {
          change,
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
        settle()
        counts.refused += 1
        counts.asked += Number('changed' in next)
        return
      }
      const before = fieldsOf(saved)
      saved = retaining({ ...next, instructions: '' })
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
      const { change: answered, saved: answer } = sent
      draft = afterSave(draft, answered, answer)
      loaded = sent.revision
      const now = fieldsOf(answer)
      const { title, supplier } = answered.settings
      if (title) {
        delete allowed.title
      }
      if (supplier || answered.drafts.length) {
        SUPPLIER.forEach((field) => delete allowed[field])
      }
      // Dropping a record says nothing of what it holds by then.
      const units = [
        ...(title ? ['title'] : []),
        ...(supplier ? ['choice'] : []),
        ...(answered.drafts.some(({ value }) => value) ? RECORD : []),
      ]
      for (const field of units as Field[]) {
        seen[field] = now[field]
      }
      settle()
      sent = null
    },
    keep() {
      if (!conflict || upload) {
        return
      }
      const { values: mine, base } = draft
      const merged = mergeSaved(withPermissionsEnded(draft), saved, {
        units: SETTINGS_UNITS,
        permitted: new Set(SETTINGS_UNITS),
      })
      draft = merged.draft
      loaded = revision
      conflict = false
      const now = fieldsOf(saved)
      // One record under one name is merged, so only what was typed in it is allowed. Under two
      // names, or given back after the batch lost it, it is the operator's whole.
      const choice = typed.choice !== undefined || names(saved)
      const one =
        names(mine) && choice && companyOf(base) && companyOf(mine)?.name === companyOf(saved)?.name
      const asked = merged.conflicts.includes('supplier')
      // Both sides made the same change, so nothing of it is left to save.
      const compared = asked && !one ? (['title', 'choice'] as const) : FIELDS
      compared
        .filter((field) => typed[field] === now[field])
        .forEach((field) => {
          seen[field] = now[field]
          delete typed[field]
        })
      allowed = merged.conflicts.includes('title') ? { title: now.title } : {}
      if (asked) {
        SUPPLIER.filter((field) => !one || typed[field] !== undefined).forEach((field) => {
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
    saved = retaining(next)
    revision += 1
  }

  /** A new supplier that a Part names stays when the settings no longer use it. */
  function retaining(next: Held): Held {
    const keeps = partNames && !companyOf(next)
    return keeps ? { ...next, drafts: [...next.drafts, ...saved.drafts] } : next
  }

  const theirs: Record<string, () => void> = {
    'their title': () => save(withSettings(saved, { title: `Their title ${revision}` })),
    'their name': () => save(withCompany(saved, { name: `Their name ${revision}` })),
    'their description': () => save(withCompany(saved, { description: `Theirs ${revision}` })),
    'their logo': () => save(withCompany(saved, { logo: logoOf(`their logo ${revision}`) })),
    'their choice': () =>
      save(
        names(saved)
          ? { ...withSettings(saved, { supplier: NO_CHOICE }), drafts: [] }
          : {
              ...withSettings(saved, { supplier: CHOSEN }),
              drafts: companyOf(saved) ? saved.drafts : START.drafts,
            },
      ),
  }
  // Each seed favours some events, so that ones which are rarely close together often are.
  const quiet = alone || seed % 3 === 0
  const events = Object.keys(quiet ? mine : { ...mine, ...theirs }).flatMap((name) =>
    Array.from({ length: pick(WEIGHTS) }, () => name),
  )

  function step(name: string) {
    trace.push(name)
    const was = named()
    const entered = was && RECORD.some((field) => typed[field] !== undefined)
    ;(mine[name] ?? theirs[name])()
    const shown = fieldsOf(draft.values)
    // What was entered of a supplier never goes by itself because others chose another.
    if (entered && !UNDOES.includes(name)) {
      expect(named()).toBe(true)
    }
    // What was typed in a supplier no longer chosen isn't shown, and can follow what is saved.
    const chosen = was && named() && name !== 'pick another supplier'
    RECORD.filter((field) => !chosen && typed[field] !== shown[field]).forEach((field) => {
      delete typed[field]
    })
    look()
    for (const field of FIELDS.filter((each) => typed[each] !== undefined)) {
      expect([field, shown[field]]).toEqual([field, typed[field]])
    }
    expect(alone && conflict).toBe(false)
  }

  try {
    if (!alone) {
      for (const name of OPENINGS[seed % OPENINGS.length]) {
        // Half of them have other events in between, to reach the orders close to each opening.
        if (seed % 2 === 1 && random() < 0.25) {
          step(pick(events) ?? name)
        }
        step(name)
      }
    }
    for (let at = 0; at < steps; at += 1) {
      step(pick(events) ?? 'type a title')
    }
    for (let round = 0; round < 3; round += 1) {
      FINISH.forEach(step)
    }
    expect(unsaved()).toBe(false)
    expect(draft.kept).toEqual({})
    const [shown, now] = [fieldsOf(draft.values), fieldsOf(saved)]
    for (const field of named() ? FIELDS : (['title', 'choice'] as const)) {
      expect([field, shown[field]]).toEqual([field, now[field]])
    }
  } catch (error) {
    throw new Error(`Seed ${seed} failed after [${trace.join(', ')}]`, { cause: error })
  }
  return counts
}

const HARNESS = 'frontend/settings-merge-order'
/** CI's count from here includes the seed that finds a choice both sides made being taken for an edit. */
const FIRST_SEED = 16_201

it('the form never replaces what the operator didn’t see or allow, in any order', () => {
  const executed = executedTuples(HARNESS, 'two-clients')
  const total = { kept: 0, refused: 0, saved: 0, logos: 0, asked: 0, dropped: 0 }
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
