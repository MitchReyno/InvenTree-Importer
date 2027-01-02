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
 * One form and another client change a title and which supplier is used, and edit two new ones, in
 * random orders. The server here refuses an older batch revision, as `lockCaptureForEdit` does,
 * then applies `settingsAfter`, as `applyBatchSettingsChange` does (both in
 * `intake-server/src/capture/capture.service.ts`). It keeps a new supplier that a Part names, as
 * `applyDrafts` does (`intake-server/src/capture/settings-intent.service.ts`). An upload raises no
 * batch revision, as in `upload` (`intake-server/src/media/media.service.ts`).
 * The page's own rules are modelled too: one request at a time, and while a logo waits nothing
 * newer is followed and Keep isn't available.
 */

const IDS = {
  first: '60000000-0000-4000-8000-000000000006',
  second: '60000000-0000-4000-8000-000000000016',
}
type Name = keyof typeof IDS
const NAMES = Object.keys(IDS) as Name[]
const LOGO_VERSION = '70000000-0000-4000-8000-000000000007'

type Company = Extract<CaptureReferenceDraftDto, { kind: 'company' }>['value']
type Supplier = Held['settings']['supplier']
type Unit = 'title' | 'supplier'
/** `title`, `choice`, or a new supplier's field, such as `first.name`. */
type Fields = Record<string, string>

const fieldsIn = (name: Name) => ['name', 'description', 'logo'].map((field) => `${name}.${field}`)

const { order, supplier: NO_CHOICE } = emptySettingsIntent()
const CHOICES: Record<'none' | 'another' | Name, Supplier> = {
  none: NO_CHOICE,
  another: {
    absent: false,
    selection: {
      mode: 'existing',
      reference: {
        observation_id: '90000000-0000-4000-8000-000000000009',
        target_context_id: '90000000-0000-4000-8000-000000000010',
        model: 'company',
        pk: '7',
      },
    },
  },
  first: { absent: false, selection: { mode: 'draft', draft_id: IDS.first } },
  second: { absent: false, selection: { mode: 'draft', draft_id: IDS.second } },
}

const companyDraft = (name: Name): CaptureReferenceDraftDto => ({
  draft_id: IDS[name],
  kind: 'company',
  value: { name: `The ${name}`, description: '', also_manufacturer: false, logo: null },
})

const starting = (choice: keyof typeof CHOICES, drafts: Name[]): Held => ({
  settings: {
    title: 'Title',
    default_location: { mode: 'unset' },
    supplier: CHOICES[choice],
    order_number: order.reference,
    purchase_date: order.purchase_date,
    shared_tags: [],
    auto_tags: false,
    purchase_order: null,
    batch_note: null,
    order_note: null,
  },
  drafts: drafts.map(companyDraft),
  instructions: '',
})

const STEPS = 40
const WEIGHTS = [0, 1, 1, 2, 5]

type Opening = { start: 'first' | 'none'; part?: boolean; steps: string[] }

/** Most seeds open with a conflict, and a logo chosen during it or right after Keep. */
const CONFLICT = ['type a description', 'their logo', 'their description', 'send', 'land']
const UPLOAD = ['choose a logo', 'start the upload']
const OPENINGS: Opening[] = [
  { start: 'first', steps: [] },
  { start: 'none', steps: [] },
  { start: 'first', steps: [...CONFLICT, ...UPLOAD, 'uploaded', 'keep'] },
  { start: 'first', steps: [...CONFLICT, ...UPLOAD, 'upload lost', 'drop the logo', 'keep'] },
  { start: 'first', steps: [...CONFLICT, 'keep', ...UPLOAD, 'uploaded', 'send', 'land'] },
  // The form's base is then older than the batch.
  {
    start: 'first',
    steps: [
      ...CONFLICT,
      ...['keep', 'toggle No supplier', 'put back', 'send', 'type a name', 'land', 'answer'],
    ],
  },
  // A kept choice of another supplier is undone before its save is answered.
  {
    start: 'first',
    part: true,
    steps: [
      ...['type a description', 'pick another', 'their logo', 'send', 'land', 'keep', 'send'],
      ...['pick first', 'land', 'answer'],
    ],
  },
  // Only the record is changed after Keep, while another client's choice is saved.
  {
    start: 'first',
    part: true,
    steps: [
      ...['type a description', 'they pick none', 'send', 'land', 'keep', 'type a description'],
      ...['send', 'land', 'answer'],
    ],
  },
  // A supplier that only a Part named is seen first as another client has it.
  {
    start: 'none',
    steps: [
      ...['pick another', 'they edit second', 'send', 'land', 'keep', 'pick second'],
      ...['they edit second', 'send', 'land', 'keep', 'send', 'land'],
    ],
  },
]

const FINISH = [
  ...['land', 'answer', 'start the upload', 'retry the upload', 'uploaded', 'keep', 'send'],
  ...['land', 'answer', 'follow'],
]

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

const companyOf = ({ drafts }: Pick<BatchSettingsState, 'drafts'>, name: Name) =>
  drafts.find(({ draft_id: id }) => id === IDS[name])?.value as Company | undefined

const chosenIn = ({ settings }: BatchSettingsState) =>
  NAMES.find((name) => draftsInUse(settings).has(IDS[name]))

function fieldsOf(held: BatchSettingsState): Fields {
  const fields: Fields = {
    title: held.settings.title,
    choice: JSON.stringify(held.settings.supplier),
  }
  for (const name of NAMES) {
    const company = companyOf(held, name)
    fields[`${name}.name`] = company?.name ?? ''
    fields[`${name}.description`] = company?.description ?? ''
    fields[`${name}.logo`] = company?.logo?.evidence_id ?? ''
  }
  return fields
}

/** What the operator sees of a setting: a supplier is the choice and the new one it names. */
function shownIn(unit: Unit, held: BatchSettingsState) {
  if (unit === 'title') {
    return ['title']
  }
  const chosen = chosenIn(held)
  return ['choice', ...(chosen ? fieldsIn(chosen) : [])]
}

const withCompany = <State extends BatchSettingsState>(
  held: State,
  name: Name,
  change: Partial<Company>,
) => ({
  ...held,
  drafts: held.drafts.map((draft) =>
    draft.draft_id === IDS[name] ? { ...draft, value: { ...draft.value, ...change } } : draft,
  ),
})

const withSettings = <State extends BatchSettingsState>(
  held: State,
  settings: Partial<State['settings']>,
) => ({ ...held, settings: { ...held.settings, ...settings } })

type Sent = {
  change: NonNullable<ReturnType<typeof settingsEdit>>
  revision: number
  /** What the form could replace when this was sent, and what was typed by then. */
  seen: Fields
  allowed: Fields
  typed: Fields
  saved?: Held
}

function run(seed: number, steps: number, alone: boolean) {
  const random = generator(seed)

  const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)]

  const opening = OPENINGS[seed % OPENINGS.length]
  const firstHasPart = opening.part ?? random() < 0.5
  const parts = new Set<Name>(firstHasPart ? NAMES : ['second'])
  const START = starting(
    opening.start,
    opening.start === 'first' || firstHasPart ? NAMES : ['second'],
  )
  let saved = START
  let revision = 1
  let draft: SettingsDraft = { values: START, base: START, kept: {} }
  let loaded = 1
  let sent: Sent | null = null
  let conflict = false
  let upload: { name: Name; state: 'waiting' | 'sent' | 'lost' } | null = null
  let count = 0
  // The model: what each field was typed over, what Keep allowed it to replace, what was typed,
  // and what the form last read.
  const seen = fieldsOf(START)
  let allowed: Fields = {}
  const typed: Fields = {}
  let read = fieldsOf(START)
  const trace: string[] = []
  const counts = { kept: 0, refused: 0, saved: 0, logos: 0, asked: 0, dropped: 0 }

  const chosen = () => chosenIn(draft.values)

  /** What the page would send. It leaves out a record that no setting uses. */
  const edit = () => {
    const used = draftsInUse(draft.values.settings)
    const drafts = draft.values.drafts.filter(({ draft_id: id }) => used.has(id))
    return settingsEdit(draft.base, { ...draft.values, drafts })
  }

  /** The new suppliers that neither the form nor what it was taken from chooses. */
  const loose = () => {
    const before = draft.kept.supplier?.before ?? draft.base
    const held = [chosenIn(draft.values), chosenIn(before)]
    return NAMES.filter((name) => !held.includes(name))
  }

  const unsaved = () => upload !== null || edit() !== null

  /** One request goes at a time, and one without an answer holds the next back. */
  const busy = () => sent !== null || upload?.state === 'sent' || upload?.state === 'lost'

  const forget = (fields: readonly string[]) => fields.forEach((field) => delete typed[field])

  /** A setting that is as it was read has nothing typed in it left to save. */
  function accept(unit: Unit) {
    const shown = fieldsOf(draft.values)
    const fields = shownIn(unit, draft.values)
    if (fields.every((field) => shown[field] === read[field])) {
      fields.forEach((field) => {
        seen[field] = read[field]
      })
      forget(fields)
    }
  }

  const settle = () => forget(Object.keys(typed).filter((field) => typed[field] === seen[field]))

  /** The operator's change to one setting, which ends what Keep allowed for it. */
  function change(unit: Unit, next: SettingsDraft, entered: Fields) {
    const before = fieldsOf(draft.values)
    const permitted = unit in draft.kept
    Object.assign(typed, entered)
    draft = next
    const now = fieldsOf(draft.values)
    const fields = shownIn(unit, draft.values)
    if (Object.keys(now).some((field) => before[field] !== now[field] && fields.includes(field))) {
      const ended = unit === 'title' ? ['title'] : Object.keys(now).filter((it) => it !== 'title')
      ended.forEach((field) => delete allowed[field])
    }
    const taken = permitted && !(unit in draft.kept)
    if (taken && fields.every((field) => now[field] === read[field])) {
      // While its save is on its way, going back to what Keep replaced is an edit of its own.
      fields.forEach((field) => {
        seen[field] = now[field]
        typed[field] = now[field]
      })
    }
    if (!sent) {
      settle()
    }
  }

  const changeValues = (unit: Unit, values: Held, entered: Fields) =>
    change(unit, afterChange({ ...draft, values }), entered)

  function choose(supplier: Supplier) {
    const values = withSettings(draft.values, { supplier })
    changeValues('supplier', values, { choice: fieldsOf(values).choice })
  }

  function type(field: 'name' | 'description', value?: string) {
    const name = chosen()
    if (name) {
      count += 1
      const text = value ?? `${field} ${count}`
      const values = withCompany(draft.values, name, { [field]: text })
      changeValues('supplier', values, { [`${name}.${field}`]: text })
    }
  }

  function title(value: string) {
    changeValues('title', withSettings(draft.values, { title: value }), { title: value })
  }

  const pickNamed = (name: Name) => () => companyOf(draft.values, name) && choose(CHOICES[name])

  function checkSaved({ seen: over, allowed: kept, typed: given }: Sent, was: Held) {
    const [before, after] = [fieldsOf(was), fieldsOf(saved)]
    const changed = Object.keys(before).filter((field) => before[field] !== after[field])
    const used = chosenIn(saved)
    for (const field of changed) {
      const name = NAMES.find((each) => field.startsWith(`${each}.`))
      if (name && name !== used) {
        // Left to a Part, or gone. Only what was seen of it may go with the settings' choice.
        expect([field, after[field]]).toEqual([field, ''])
        if (name !== chosenIn(was)) {
          continue
        }
      } else if (name && !companyOf(was, name)) {
        continue
      } else {
        expect([field, field in given || field in kept]).toEqual([field, true])
      }
      expect([field, over[field], kept[field]]).toContain(before[field])
    }
  }

  const mine: Record<string, () => void> = {
    'type a title'() {
      count += 1
      title(`title ${count}`)
    },
    'type a name': () => type('name'),
    'type a description': () => type('description'),
    'put back'() {
      const name = chosen()
      const fields = ['title', ...(name ? [`${name}.name`, `${name}.description`] : [])]
      const field = pick(fields.filter((each) => each in typed))
      if (field === 'title') {
        title(seen.title)
      } else if (field) {
        type(field.endsWith('.name') ? 'name' : 'description', seen[field])
      }
    },
    'toggle No supplier'() {
      const { supplier } = draft.values.settings
      if (chosen()) {
        choose({ ...supplier, absent: !supplier.absent })
      }
    },
    'pick none': () => choose(CHOICES.none),
    'pick another': () => choose(CHOICES.another),
    'pick first': pickNamed('first'),
    'pick second': pickNamed('second'),
    'remove the logo'() {
      const name = chosen()
      if (name && !upload && companyOf(draft.values, name)?.logo) {
        const values = withCompany(draft.values, name, { logo: null })
        changeValues('supplier', values, { [`${name}.logo`]: '' })
      }
    },
    'choose a logo'() {
      const name = chosen()
      if (name && !upload) {
        upload = { name, state: 'waiting' }
      }
    },
    // It goes during a conflict too, as it replaces nothing.
    'start the upload'() {
      if (upload?.state === 'waiting' && !busy()) {
        upload.state = 'sent'
      }
    },
    uploaded() {
      if (upload?.state === 'sent') {
        const { name } = upload
        upload = null
        const shown = companyOf(draft.values, name)
        const entered = JSON.stringify(shown) !== JSON.stringify(companyOf(draft.base, name))
        if (shown && (entered || !loose().includes(name))) {
          count += 1
          const logo = `logo ${count}`
          change('supplier', withLogo(draft, IDS[name], logoOf(logo)), { [`${name}.logo`]: logo })
          counts.logos += 1
        }
      }
    },
    'upload refused'() {
      upload = upload?.state === 'sent' ? null : upload
    },
    // The client's deadline ends one that hangs, so it is one whose answer was lost.
    'upload lost'() {
      if (upload?.state === 'sent') {
        upload.state = 'lost'
      }
    },
    'retry the upload'() {
      if (upload?.state === 'lost') {
        upload.state = 'sent'
      }
    },
    'drop the logo'() {
      if (upload && upload.state !== 'sent') {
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
      const was = saved
      save({ ...next, instructions: '' })
      checkSaved(sent, was)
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
      read = fieldsOf(answer)
      const { title: titled, supplier } = answered.settings
      // Dropping a record says nothing of what it holds by then.
      const records = NAMES.filter((name) =>
        answered.drafts.some(({ draft_id: id, value }) => value && id === IDS[name]),
      )
      if (titled) {
        delete allowed.title
        seen.title = read.title
      }
      if (supplier || answered.drafts.length) {
        allowed = 'title' in allowed ? { title: allowed.title } : {}
      }
      for (const field of [...(supplier ? ['choice'] : []), ...records.flatMap(fieldsIn)]) {
        seen[field] = read[field]
      }
      settle()
      accept('title')
      accept('supplier')
      sent = null
    },
    keep() {
      if (!conflict || upload) {
        return
      }
      const merged = mergeSaved(withPermissionsEnded(draft), saved, {
        units: SETTINGS_UNITS,
        permitted: new Set(SETTINGS_UNITS),
      })
      draft = merged.draft
      loaded = revision
      conflict = false
      read = fieldsOf(saved)
      allowed = {}
      for (const unit of ['title', 'supplier'] as const) {
        if (merged.conflicts.includes(unit)) {
          // All of what it names was asked about, in the operator's version and the saved one.
          for (const field of [...shownIn(unit, draft.values), ...shownIn(unit, saved)]) {
            allowed[field] = read[field]
          }
        } else {
          accept(unit)
        }
      }
      counts.kept += merged.conflicts.length
    },
    follow() {
      if (!sent && !unsaved()) {
        draft = mergeSaved(draft, saved, { units: SETTINGS_UNITS, permitted: new Set() }).draft
        loaded = revision
        conflict = false
        read = fieldsOf(saved)
        allowed = {}
      }
    },
  }

  /** A new supplier that neither the settings nor a Part name goes. */
  function save(next: Held) {
    const used = chosenIn(next)
    const names = NAMES.filter((name) => name === used || parts.has(name))
    const drafts = [...next.drafts, ...saved.drafts].filter(
      ({ draft_id: id }, at, all) =>
        names.some((name) => IDS[name] === id) &&
        all.findIndex((draft) => draft.draft_id === id) === at,
    )
    saved = { ...next, drafts }
    revision += 1
  }

  function theyPick(choice: keyof typeof CHOICES) {
    const name = NAMES.find((each) => each === choice)
    const known = !name || companyOf(saved, name)
    const drafts = known ? saved.drafts : [...saved.drafts, companyDraft(name)]
    save({ ...withSettings(saved, { supplier: CHOICES[choice] }), drafts })
  }

  /** They can only edit one they chose, so this chooses it, and then goes back to what was there. */
  function theyEdit(name: Name, edited: Partial<Company>) {
    const was = saved
    if (!companyOf(was, name)) {
      return
    }
    if (chosenIn(was) !== name) {
      theyPick(name)
    }
    save(withCompany(saved, name, edited))
    if (chosenIn(was) !== name) {
      const drafts = [...saved.drafts, ...was.drafts]
      save({ ...withSettings(saved, { supplier: was.settings.supplier }), drafts })
    }
  }

  const theirs: Record<string, () => void> = {
    'their title': () => save(withSettings(saved, { title: `Their title ${revision}` })),
    'their name': () => theyEdit('first', { name: `Their name ${revision}` }),
    'their description': () => theyEdit('first', { description: `Theirs ${revision}` }),
    'their logo': () => theyEdit('first', { logo: logoOf(`their logo ${revision}`) }),
    'they edit second': () => theyEdit('second', { description: `Theirs ${revision}` }),
    'they pick none': () => theyPick('none'),
    'they pick another': () => theyPick('another'),
    'they pick first': () => theyPick('first'),
    'they pick second': () => theyPick('second'),
    'they toggle No supplier'() {
      const { supplier } = saved.settings
      if (chosenIn(saved)) {
        save(withSettings(saved, { supplier: { ...supplier, absent: !supplier.absent } }))
      }
    },
    'a Part lets go'() {
      parts.delete(pick(NAMES))
      revision += 1
    },
  }
  // Each seed favours some events, so that ones which are rarely close together often are.
  const quiet = alone || seed % 3 === 0
  const events = Object.keys(quiet ? mine : { ...mine, ...theirs }).flatMap((name) =>
    Array.from({ length: pick(WEIGHTS) }, () => name),
  )

  /** A read or a save leaves a supplier that nothing chooses with nothing unsaved in it. */
  function checkLoose() {
    const [shown, from] = [fieldsOf(draft.values), fieldsOf(draft.base)]
    for (const name of loose().filter((each) => companyOf(draft.base, each))) {
      for (const field of fieldsIn(name)) {
        expect(['as read', field, shown[field]]).toEqual(['as read', field, from[field]])
      }
    }
  }

  /**
   * The form differs from what it was taken from only where the operator changed it, apart from a
   * draft that Keep allowed. A supplier no longer chosen counts, as it can be picked again.
   */
  function checkBase() {
    const [shown, from] = [fieldsOf(draft.values), fieldsOf(draft.base)]
    const { title: titleKept, supplier: kept } = draft.kept
    const fields = [...(titleKept ? [] : ['title']), ...(kept ? [] : ['choice'])]
    const permitted = kept && [chosenIn(kept.draft), chosenIn(kept.before)]
    for (const name of NAMES.filter((each) => !permitted?.includes(each))) {
      if (companyOf(draft.base, name)) {
        fields.push(...fieldsIn(name))
      }
    }
    for (const field of fields.filter((each) => shown[each] !== from[each])) {
      expect(['changed here', field, field in typed]).toEqual(['changed here', field, true])
    }
  }

  function step(name: string) {
    trace.push(name)
    const before = draft
    const was = chosen()
    const entered = was && fieldsIn(was).some((field) => field in typed)
    ;(mine[name] ?? theirs[name])()
    const shown = fieldsOf(draft.values)
    // What was entered of a supplier never goes by itself because others chose another.
    if (entered && !name.startsWith('pick') && !['put back', 'remove the logo'].includes(name)) {
      expect(chosen()).toBe(was)
    }
    const visible = [...shownIn('title', draft.values), ...shownIn('supplier', draft.values)]
    // What was typed in a supplier no longer chosen isn't shown, and can follow what is saved.
    const stays = [...shownIn('title', draft.values), 'choice', ...(was ? fieldsIn(was) : [])]
    forget(
      Object.keys(typed).filter(
        (field) =>
          !(visible.includes(field) && stays.includes(field)) && typed[field] !== shown[field],
      ),
    )
    for (const field of visible) {
      if (field in typed) {
        expect([field, shown[field]]).toEqual([field, typed[field]])
      } else {
        // A field nobody typed in is what the operator sees.
        seen[field] = shown[field]
      }
    }
    checkBase()
    if (draft !== before && ['answer', 'keep', 'follow'].includes(name)) {
      checkLoose()
    }
    expect(alone && conflict).toBe(false)
  }

  try {
    if (!alone) {
      for (const name of opening.steps) {
        // Half of them have other events in between, to reach the orders close to each opening.
        if (Math.floor(seed / OPENINGS.length) % 2 === 1 && random() < 0.25) {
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
    for (const field of ['title', ...shownIn('supplier', draft.values)]) {
      expect([field, shown[field]]).toEqual([field, now[field]])
    }
  } catch (error) {
    throw new Error(`Seed ${seed} failed after [${trace.join(', ')}]`, { cause: error })
  }
  return counts
}

const HARNESS = 'frontend/settings-merge-order'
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
