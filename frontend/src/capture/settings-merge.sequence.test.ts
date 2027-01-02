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
  putBack,
  withLogo,
  withPermissionsEnded,
  type Held,
  type SettingsDraft,
} from './settings-merge'

/*
 * One form and another client change a title, a purchase order, and which supplier and location are
 * used, and edit two new ones of each, in random orders. The server here refuses an older batch
 * revision, as `lockCaptureForEdit` does, then applies `settingsAfter`, as
 * `applyBatchSettingsChange` does (both in `intake-server/src/capture/capture.service.ts`).
 * It keeps a new supplier that a Part names, as `applyDrafts` does
 * (`intake-server/src/capture/settings-intent.service.ts`). An upload raises no batch revision, as
 * in `upload` (`intake-server/src/media/media.service.ts`).
 * The page's own rules are modelled too: one request at a time, and while a logo waits nothing
 * newer is followed and Keep isn't available.
 */

const IDS = {
  first: '60000000-0000-4000-8000-000000000006',
  second: '60000000-0000-4000-8000-000000000016',
  shelf: '60000000-0000-4000-8000-000000000026',
  bay: '60000000-0000-4000-8000-000000000036',
}
type Name = keyof typeof IDS
const NAMES = Object.keys(IDS) as Name[]
const SUPPLIERS: Name[] = ['first', 'second']
const PLACES: Name[] = ['shelf', 'bay']
const ORDER_IDS = {
  mine: '80000000-0000-4000-8000-000000000008',
  theirs: '80000000-0000-4000-8000-000000000018',
}
const LOGO_VERSION = '70000000-0000-4000-8000-000000000007'

type Company = Extract<CaptureReferenceDraftDto, { kind: 'company' }>['value']
type Supplier = Held['settings']['supplier']
type Place = Held['settings']['default_location']
type Order = NonNullable<Held['settings']['purchase_order']>
const UNITS = ['title', 'supplier', 'default_location', 'purchase_order'] as const
type Unit = (typeof UNITS)[number]
/** A setting's name for its own choice, or a new record's field, such as `first.name`. */
type Fields = Record<string, string>

const unitOf = (name: Name): Unit => (PLACES.includes(name) ? 'default_location' : 'supplier')

const namesIn = (unit: Unit) => NAMES.filter((name) => unitOf(name) === unit)

const fieldsIn = (name: Name) =>
  ['name', 'description', ...(SUPPLIERS.includes(name) ? ['logo'] : [])].map(
    (field) => `${name}.${field}`,
  )

const allFieldsIn = (unit: Unit): string[] => [unit, ...namesIn(unit).flatMap(fieldsIn)]

const { order, supplier: NO_CHOICE } = emptySettingsIntent()
const CHOICES: Record<'none' | 'another' | 'first' | 'second', Supplier> = {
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

const PLACE_CHOICES: Record<'nowhere' | 'shelf' | 'bay', Place> = {
  nowhere: { mode: 'unset' },
  shelf: { mode: 'draft', draft_id: IDS.shelf },
  bay: { mode: 'draft', draft_id: IDS.bay },
}

const newRecord = (name: Name): CaptureReferenceDraftDto => {
  const value = { name: `The ${name}`, description: '' }
  return PLACES.includes(name)
    ? { draft_id: IDS[name], kind: 'location', value: { ...value, parent: null } }
    : {
        draft_id: IDS[name],
        kind: 'company',
        value: { ...value, also_manufacturer: false, logo: null },
      }
}

const firstOrder = (draft_id: string): Order => ({
  draft_id,
  enabled: true,
  receiving: 'receive',
  missing_sku: 'ask',
})

type Start = {
  supplier: keyof typeof CHOICES
  place: keyof typeof PLACE_CHOICES
  order: Order | null
}

const starting = ({ supplier, place, order: saved }: Start, drafts: Name[]): Held => ({
  settings: {
    title: 'Title',
    default_location: PLACE_CHOICES[place],
    supplier: CHOICES[supplier],
    order_number: order.reference,
    purchase_date: order.purchase_date,
    shared_tags: [],
    auto_tags: false,
    purchase_order: saved,
    batch_note: null,
    order_note: null,
  },
  drafts: drafts.map(newRecord),
  instructions: '',
})

const STEPS = 40
const WEIGHTS = [0, 1, 1, 2, 5]

type Opening = {
  start: 'first' | 'none'
  part?: boolean
  place?: 'shelf' | 'nowhere'
  order?: 'none' | 'saved'
  steps: string[]
}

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
  // Both turn on the first order, and one is changed again once it is kept.
  {
    start: 'none',
    order: 'none',
    steps: [
      ...['switch the order', 'they switch the order', 'send', 'land', 'keep'],
      ...['they change Receiving', 'change Receiving', 'send', 'land', 'keep', 'send', 'land'],
    ],
  },
  {
    start: 'none',
    order: 'saved',
    steps: [
      ...['change Receiving', 'they change Lots without a number', 'send', 'land', 'keep'],
      ...['put the order back', 'change Lots without a number', 'send', 'land', 'answer'],
    ],
  },
  {
    start: 'none',
    place: 'shelf',
    steps: [
      ...['describe the place', 'they pick bay', 'send', 'land', 'keep', 'pick bay'],
      ...['describe the place', 'they edit bay', 'send', 'land', 'keep', 'send', 'land'],
    ],
  },
]

const FINISH = [
  ...['land', 'answer', 'start the upload', 'retry the upload', 'uploaded', 'keep', 'send'],
  ...['land', 'answer', 'follow'],
]

const MISSING_SKU = ['ask', 'link', 'placeholder'] as const

const switched = (order: Order | null, id: string) =>
  order ? { ...order, enabled: !order.enabled } : firstOrder(id)

const withReceiving = (order: Order | null): Order | null =>
  order && { ...order, receiving: order.receiving === 'receive' ? 'link' : 'receive' }

const withMissingSku = (order: Order | null, missing_sku: Order['missing_sku']) =>
  order && { ...order, missing_sku }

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

const recordIn = ({ drafts }: Pick<BatchSettingsState, 'drafts'>, name: Name) =>
  drafts.find(({ draft_id: id }) => id === IDS[name])

const logoIn = (record: CaptureReferenceDraftDto | undefined) =>
  record?.kind === 'company' ? record.value.logo : null

const chosenIn = (unit: Unit, { settings }: BatchSettingsState) =>
  namesIn(unit).find((name) => draftsInUse(settings).has(IDS[name]))

function fieldsOf(held: BatchSettingsState): Fields {
  const fields: Fields = {}
  for (const unit of UNITS) {
    fields[unit] = JSON.stringify(held.settings[unit])
  }
  for (const name of NAMES) {
    const record = recordIn(held, name)
    fields[`${name}.name`] = record?.value.name ?? ''
    fields[`${name}.description`] = record?.value.description ?? ''
    if (SUPPLIERS.includes(name)) {
      fields[`${name}.logo`] = logoIn(record)?.evidence_id ?? ''
    }
  }
  return fields
}

/** What the operator sees of a setting: its choice, and the new record that names. */
function shownIn(unit: Unit, held: BatchSettingsState) {
  const chosen = chosenIn(unit, held)
  return [unit, ...(chosen ? fieldsIn(chosen) : [])]
}

const withFields = <State extends BatchSettingsState>(
  held: State,
  name: Name,
  change: Partial<Company>,
) => ({
  ...held,
  drafts: held.drafts.map((draft) =>
    draft.draft_id === IDS[name]
      ? ({ ...draft, value: { ...draft.value, ...change } } as CaptureReferenceDraftDto)
      : draft,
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
  // Only a supplier is kept by a Part. A location goes once no setting names it.
  const parts = new Set<Name>(firstHasPart ? SUPPLIERS : ['second'])
  const place = opening.place ?? pick(['shelf', 'nowhere'] as const)
  const ordered = opening.order ?? pick(['none', 'saved'] as const)
  const START = starting(
    {
      supplier: opening.start,
      place,
      order: ordered === 'saved' ? firstOrder(ORDER_IDS.theirs) : null,
    },
    [
      ...(opening.start === 'first' || firstHasPart ? SUPPLIERS : (['second'] as const)),
      ...(place === 'shelf' ? (['shelf'] as const) : []),
    ],
  )
  // Each client makes a record under an ID of its own, which the other knows only once it is saved.
  const everSaved = new Set<Name>(NAMES.filter((name) => recordIn(START, name)))
  const madeHere = new Set<Name>()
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
  let lastRead = START
  let read = fieldsOf(START)
  const trace: string[] = []
  const counts = { kept: 0, refused: 0, saved: 0, logos: 0, asked: 0, dropped: 0 }

  const chosen = () => chosenIn('supplier', draft.values)

  /** What the page would send. It leaves out a record that no setting uses. */
  const edit = () => {
    const used = draftsInUse(draft.values.settings)
    const drafts = draft.values.drafts.filter(({ draft_id: id }) => used.has(id))
    return settingsEdit(draft.base, { ...draft.values, drafts })
  }

  /** The new records that neither the form nor what it was taken from chooses. */
  const loose = () =>
    NAMES.filter((name) => {
      const unit = unitOf(name)
      const before = draft.kept[unit]?.before ?? draft.base
      return ![chosenIn(unit, draft.values), chosenIn(unit, before)].includes(name)
    })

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
      allFieldsIn(unit).forEach((field) => delete allowed[field])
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

  function choose(unit: Unit, settings: Partial<Held['settings']>) {
    const values = withSettings(draft.values, settings)
    changeValues(unit, values, { [unit]: fieldsOf(values)[unit] })
  }

  const chooseSupplier = (supplier: Supplier) => choose('supplier', { supplier })

  const choosePlace = (value: Place) => choose('default_location', { default_location: value })

  function type(unit: Unit, field: 'name' | 'description', value?: string) {
    const name = chosenIn(unit, draft.values)
    if (name) {
      count += 1
      const text = value ?? `${field} ${count}`
      const values = withFields(draft.values, name, { [field]: text })
      changeValues(unit, values, { [`${name}.${field}`]: text })
    }
  }

  const title = (value: string) => choose('title', { title: value })

  const pickNamed = (name: 'first' | 'second') => () =>
    recordIn(draft.values, name) && chooseSupplier(CHOICES[name])

  const order = () => draft.values.settings.purchase_order

  function changeOrder(next: Order | null) {
    if (next) {
      choose('purchase_order', { purchase_order: next })
    }
  }

  /** A location is made here, or picked again while the form still has it. */
  const pickPlace = (name: 'shelf' | 'bay') => () => {
    const known = recordIn(draft.values, name)
    if (!known && everSaved.has(name)) {
      return
    }
    madeHere.add(name)
    const made = newRecord(name)
    const values = {
      ...withSettings(draft.values, { default_location: PLACE_CHOICES[name] }),
      drafts: known ? draft.values.drafts : [...draft.values.drafts, made],
    }
    const entered = known
      ? {}
      : { [`${name}.name`]: made.value.name, [`${name}.description`]: made.value.description }
    changeValues('default_location', values, {
      default_location: fieldsOf(values).default_location,
      ...entered,
    })
  }

  function checkSaved({ seen: over, allowed: kept, typed: given }: Sent, was: Held) {
    const [before, after] = [fieldsOf(was), fieldsOf(saved)]
    const changed = Object.keys(before).filter((field) => before[field] !== after[field])
    for (const field of changed) {
      const name = NAMES.find((each) => field.startsWith(`${each}.`))
      if (name && name !== chosenIn(unitOf(name), saved)) {
        // Left to a Part, or gone. Only what was seen of it may go with the settings' choice.
        expect([field, after[field]]).toEqual([field, ''])
        if (name !== chosenIn(unitOf(name), was)) {
          continue
        }
      } else if (name && !recordIn(was, name)) {
        continue
      } else {
        expect([field, field in given || field in kept]).toEqual([field, true])
      }
      expect([field, over[field], kept[field]]).toContain(before[field])
    }
  }

  const myPlaces: Record<string, () => void> = {
    'name the place': () => type('default_location', 'name'),
    'describe the place': () => type('default_location', 'description'),
    'pick nowhere': () => choosePlace(PLACE_CHOICES.nowhere),
    'pick shelf': pickPlace('shelf'),
    'pick bay': pickPlace('bay'),
  }

  /** As when the form finds that an order was made since, whatever is on its way. */
  function restore(unit: Unit) {
    draft = putBack(draft, lastRead, [unit])
    const now = fieldsOf(draft.values)
    for (const field of shownIn(unit, draft.values)) {
      expect(['put back', field, now[field]]).toEqual(['put back', field, read[field]])
    }
    allFieldsIn(unit).forEach((field) => delete allowed[field])
    // What was entered in a record put aside before this stays, unseen.
    for (const field of allFieldsIn(unit).filter((each) => now[each] === read[each])) {
      seen[field] = read[field]
      typed[field] = read[field]
    }
    if (!sent) {
      settle()
    }
  }

  const myOrder: Record<string, () => void> = {
    'switch the order': () => changeOrder(switched(order(), ORDER_IDS.mine)),
    'change Receiving': () => changeOrder(withReceiving(order())),
    'change Lots without a number': () => changeOrder(withMissingSku(order(), pick(MISSING_SKU))),
    'put the order back': () => restore('purchase_order'),
    'put the supplier back': () => !upload && restore('supplier'),
  }

  const mine: Record<string, () => void> = {
    'type a title'() {
      count += 1
      title(`title ${count}`)
    },
    'type a name': () => type('supplier', 'name'),
    'type a description': () => type('supplier', 'description'),
    'put back'() {
      const name = chosen()
      const fields = ['title', ...(name ? [`${name}.name`, `${name}.description`] : [])]
      const field = pick(fields.filter((each) => each in typed))
      if (field === 'title') {
        title(JSON.parse(seen.title) as string)
      } else if (field) {
        type('supplier', field.endsWith('.name') ? 'name' : 'description', seen[field])
      }
    },
    'toggle No supplier'() {
      const { supplier } = draft.values.settings
      if (chosen()) {
        chooseSupplier({ ...supplier, absent: !supplier.absent })
      }
    },
    'pick none': () => chooseSupplier(CHOICES.none),
    'pick another': () => chooseSupplier(CHOICES.another),
    'pick first': pickNamed('first'),
    'pick second': pickNamed('second'),
    'remove the logo'() {
      const name = chosen()
      if (name && !upload && logoIn(recordIn(draft.values, name))) {
        const values = withFields(draft.values, name, { logo: null })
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
        const shown = recordIn(draft.values, name)
        const entered = JSON.stringify(shown) !== JSON.stringify(recordIn(draft.base, name))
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
      lastRead = answer
      read = fieldsOf(answer)
      const answeredUnits = UNITS.filter((unit) => unit in answered.settings)
      // Dropping a record says nothing of what it holds by then.
      const records = NAMES.filter((name) =>
        answered.drafts.some(({ draft_id: id, value }) => value && id === IDS[name]),
      )
      for (const field of answeredUnits.flatMap(allFieldsIn)) {
        delete allowed[field]
      }
      for (const field of [...answeredUnits, ...records.flatMap(fieldsIn)]) {
        seen[field] = read[field]
      }
      settle()
      UNITS.forEach(accept)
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
      lastRead = saved
      read = fieldsOf(saved)
      allowed = {}
      for (const unit of UNITS) {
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
        lastRead = saved
        read = fieldsOf(saved)
        allowed = {}
      }
    },
  }

  /** A new record that neither the settings nor a Part name goes. */
  function save(next: Held) {
    const names = NAMES.filter((name) => name === chosenIn(unitOf(name), next) || parts.has(name))
    const drafts = [...next.drafts, ...saved.drafts].filter(
      ({ draft_id: id }, at, all) =>
        names.some((name) => IDS[name] === id) &&
        all.findIndex((draft) => draft.draft_id === id) === at,
    )
    saved = { ...next, drafts }
    NAMES.filter((name) => recordIn(saved, name)).forEach((name) => everSaved.add(name))
    revision += 1
  }

  function theyPick(unit: Unit, settings: Partial<Held['settings']>) {
    const next = withSettings(saved, settings)
    const name = chosenIn(unit, next)
    const known = !name || recordIn(saved, name)
    if (!known && madeHere.has(name) && !everSaved.has(name)) {
      return
    }
    save({ ...next, drafts: known ? saved.drafts : [...saved.drafts, newRecord(name)] })
  }

  const theyPickSupplier = (choice: keyof typeof CHOICES) =>
    theyPick('supplier', { supplier: CHOICES[choice] })

  const theyPickPlace = (choice: keyof typeof PLACE_CHOICES) =>
    theyPick('default_location', { default_location: PLACE_CHOICES[choice] })

  /** They can only edit one they chose, so this chooses it, and then goes back to what was there. */
  function theyEdit(name: Name, edited: Partial<Company>) {
    const was = saved
    const unit = unitOf(name)
    if (!recordIn(was, name)) {
      return
    }
    const elsewhere = chosenIn(unit, was) !== name
    if (elsewhere) {
      theyPick(
        unit,
        unit === 'supplier'
          ? { supplier: CHOICES[name as 'first' | 'second'] }
          : { default_location: PLACE_CHOICES[name as 'shelf' | 'bay'] },
      )
    }
    save(withFields(saved, name, edited))
    if (elsewhere) {
      const drafts = [...saved.drafts, ...was.drafts]
      save({ ...withSettings(saved, { [unit]: was.settings[unit] }), drafts })
    }
  }

  function theyChangeOrder(next: Order | null) {
    if (next) {
      save(withSettings(saved, { purchase_order: next }))
    }
  }

  const theirPlaces: Record<string, () => void> = {
    'they edit shelf': () => theyEdit('shelf', { description: `Theirs ${revision}` }),
    'they edit bay': () => theyEdit('bay', { description: `Theirs ${revision}` }),
    'they pick nowhere': () => theyPickPlace('nowhere'),
    'they pick shelf': () => theyPickPlace('shelf'),
    'they pick bay': () => theyPickPlace('bay'),
  }

  const theirOrder: Record<string, () => void> = {
    'they switch the order': () =>
      theyChangeOrder(switched(saved.settings.purchase_order, ORDER_IDS.theirs)),
    'they change Receiving': () => theyChangeOrder(withReceiving(saved.settings.purchase_order)),
    'they change Lots without a number': () =>
      theyChangeOrder(withMissingSku(saved.settings.purchase_order, pick(MISSING_SKU))),
  }

  const theirs: Record<string, () => void> = {
    'their title': () => save(withSettings(saved, { title: `Their title ${revision}` })),
    'their name': () => theyEdit('first', { name: `Their name ${revision}` }),
    'their description': () => theyEdit('first', { description: `Theirs ${revision}` }),
    'their logo': () => theyEdit('first', { logo: logoOf(`their logo ${revision}`) }),
    'they edit second': () => theyEdit('second', { description: `Theirs ${revision}` }),
    'they pick none': () => theyPickSupplier('none'),
    'they pick another': () => theyPickSupplier('another'),
    'they pick first': () => theyPickSupplier('first'),
    'they pick second': () => theyPickSupplier('second'),
    'they toggle No supplier'() {
      const { supplier } = saved.settings
      if (chosenIn('supplier', saved)) {
        save(withSettings(saved, { supplier: { ...supplier, absent: !supplier.absent } }))
      }
    },
    'a Part lets go'() {
      parts.delete(pick(SUPPLIERS))
      revision += 1
    },
  }
  // Each seed favours some events, so that ones which are rarely close together often are.
  // By lap, so that every opening gets every kind of event.
  const lap = Math.floor(seed / OPENINGS.length)
  const quiet = alone || lap % 3 === 0
  const all = { ...mine, ...myPlaces, ...myOrder, ...theirs, ...theirPlaces, ...theirOrder }

  const weighed = (group: Record<string, () => void>) =>
    Object.keys(group).flatMap((name) => Array.from({ length: pick(WEIGHTS) }, () => name))

  // Most seeds leave locations or the order alone, so that events of one setting stay close.
  const places = lap % 4 > 1
  const orders = lap % 4 === 1 || lap % 8 === 3
  const mixed = random() < 0.5
  const events = [
    ...weighed(mine),
    ...(places ? weighed(myPlaces) : []),
    ...(orders ? weighed(myOrder) : []),
    ...(quiet ? [] : weighed(theirs)),
    ...(places && !quiet ? weighed(theirPlaces) : []),
    ...(orders && !quiet ? weighed(theirOrder) : []),
  ]

  /** A read or a save leaves a record that nothing chooses with nothing unsaved in it. */
  function checkLoose() {
    const [shown, from] = [fieldsOf(draft.values), fieldsOf(draft.base)]
    for (const name of loose().filter((each) => recordIn(draft.base, each))) {
      for (const field of fieldsIn(name)) {
        expect(['as read', field, shown[field]]).toEqual(['as read', field, from[field]])
      }
    }
  }

  /**
   * The form differs from what it was taken from only where the operator changed it, apart from a
   * draft that Keep allowed. A record no longer chosen counts, as it can be picked again.
   */
  function checkBase() {
    const [shown, from] = [fieldsOf(draft.values), fieldsOf(draft.base)]
    const fields: string[] = []
    for (const unit of UNITS) {
      const kept = draft.kept[unit]
      const permitted = kept && [chosenIn(unit, kept.draft), chosenIn(unit, kept.before)]
      const records = namesIn(unit).filter(
        (name) => !permitted?.includes(name) && recordIn(draft.base, name),
      )
      fields.push(...(kept ? [] : [unit]), ...records.flatMap(fieldsIn))
    }
    for (const field of fields.filter((each) => shown[each] !== from[each])) {
      expect(['changed here', field, field in typed]).toEqual(['changed here', field, true])
    }
  }

  function step(name: string) {
    trace.push(name)
    const before = draft
    const was = UNITS.map((unit) => chosenIn(unit, draft.values))
    const entered = was.map((name) => name && fieldsIn(name).some((field) => field in typed))
    all[name]()
    const shown = fieldsOf(draft.values)
    // What was entered of a record never goes by itself because others chose another.
    if (!name.startsWith('pick') && !name.startsWith('put') && name !== 'remove the logo') {
      UNITS.forEach((unit, at) => {
        expect([unit, entered[at] ? chosenIn(unit, draft.values) : was[at]]).toEqual([
          unit,
          was[at],
        ])
      })
    }
    const visible = UNITS.flatMap((unit) => shownIn(unit, draft.values))
    // What was typed in a record no longer chosen isn't shown, and can follow what is saved.
    const stays: string[] = [...UNITS, ...was.flatMap((each) => (each ? fieldsIn(each) : []))]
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
        if (mixed && random() < 0.25) {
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
    for (const field of UNITS.flatMap((unit) => shownIn(unit, draft.values))) {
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
    expect(Object.values(total).every((count) => count > 25)).toBe(true)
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
