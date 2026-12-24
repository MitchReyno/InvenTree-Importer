import { useSystemClock } from '#test/support/clocks.ts'
import { assert, chai, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { cancelRun } from '#/execution/authority.service.ts'
import { catalogueCreateKey } from '#/execution/effects/catalogue-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import {
  existingPartChangeKey,
  type ExistingPartChange,
} from '#/execution/effects/existing-part-changes.ts'
import {
  manufacturerDatasheetKey,
  type ManufacturerDatasheet,
} from '#/execution/effects/manufacturer-datasheets.ts'
import { DATASHEET_COMMENT, FULL_DATASHEET_COMMENT } from '#/inventory/datasheet.ts'
import { cutFrom, placed } from '#test/support/manufacturer-datasheets.ts'
import { seedPages } from '#test/support/stage-images.ts'
import type { SupportedConflictReason } from '#/execution/schema.ts'
import { gapsFillKey, type GapsFill } from '#/execution/effects/stage-effects-scope.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { DRAFTS } from '#test/support/catalogue-plan.ts'
import { generator } from '#test/support/continuation.ts'
import { EXISTING_PART } from '#test/support/effects-run-plan.ts'
import { changeOf, existingPartFixture, HELD, runChanges } from '#test/support/existing-part-run.ts'
import {
  changesCatalogue,
  manufacturerPartAddition,
  suppliedBy,
} from '#test/support/existing-part-changes.ts'
import type { FourthEffects } from '#test/support/fourth-effects.ts'
import { assertModelled, laterRun } from '#test/support/part-effects.ts'

useSystemClock()

/**
 * Seeded `/5` runs that change an existing Part or put datasheets on it, then add stock to it. Someone else changes the
 * same Part before the run, between attempts, and between any two calls an attempt makes.
 */
describe('existing-part-changes-sequence', () => {
  type Step =
    | 'acme'
    | 'value'
    | 'grade'
    | 'note'
    | 'makerPart'
    | 'supplierPart'
    | 'datasheet'
    | 'book'
    | 'stock'

  /** What someone else does in InvenTree. */
  type Change =
    | 'value_edited'
    | 'value_matched'
    | 'value_deleted'
    | 'template_deleted'
    | 'choices_changed'
    | 'note_added'
    | 'part_locked'
    | 'part_deleted'
    | 'maker_part_added'
    | 'supplier_part_added'
    | 'maker_deleted'
    | 'supplier_deleted'
    | 'maker_role_lost'
    | 'supplier_role_lost'
    | 'part_unpurchaseable'
    | 'made_maker_part_deleted'
    | 'datasheet_added'

  type Event =
    | { kind: 'change'; change: Change }
    | { kind: 'fault'; value: string }
    | { kind: 'cancel' | 'stop' | 'crash' }

  const NOTE = { template: 13, value: 'Reel' }
  const PART = `/api/part/${EXISTING_PART}/`
  const MAKER_PARTS = '/api/company/part/manufacturer/'
  const SUPPLIER_PARTS = '/api/company/part/'
  const SUPPLIER = `/api/company/${HELD.supplier}/`
  const templatePath = (pk: number) => `/api/parameter/template/${pk}/`
  const parameterPath = (pk: number) => `/api/parameter/${pk}/`

  const FILES = '/api/attachment/'
  /** `comment` tells the two files' uploads apart. */
  const WRITES: Record<Step, { method: string; path: string; comment?: string }> = {
    acme: { method: 'POST', path: '/api/company/' },
    value: { method: 'PATCH', path: parameterPath(HELD.value.pk) },
    grade: { method: 'PATCH', path: parameterPath(HELD.grade.pk) },
    note: { method: 'POST', path: '/api/parameter/' },
    makerPart: { method: 'POST', path: MAKER_PARTS },
    supplierPart: { method: 'POST', path: SUPPLIER_PARTS },
    datasheet: { method: 'POST', path: FILES, comment: DATASHEET_COMMENT },
    book: { method: 'POST', path: FILES, comment: FULL_DATASHEET_COMMENT },
    stock: { method: 'POST', path: '/api/stock/' },
  }

  /** The read that must show each change, before a step it rules out is sent. */
  function readOf(change: Change, step: Step, world: World): string | null {
    const parameters = '/api/parameter/'
    const made = `${MAKER_PARTS}${world.madeMakerPart}/`
    // A deleted Part or maker takes the manufacturer part with it.
    const files = { datasheet: made, book: made }
    const reads: Partial<Record<Change, Partial<Record<Step, string>>>> = {
      value_edited: { value: parameters },
      value_matched: { value: parameters },
      value_deleted: { value: parameters },
      template_deleted: { value: parameters },
      choices_changed: { grade: templatePath(HELD.grade.template) },
      note_added: { note: parameters },
      part_locked: { value: PART, grade: PART, note: PART },
      part_deleted: {
        value: PART,
        grade: PART,
        note: PART,
        makerPart: PART,
        supplierPart: PART,
        ...files,
        stock: PART,
      },
      maker_part_added: { makerPart: MAKER_PARTS },
      supplier_part_added: { supplierPart: SUPPLIER_PARTS },
      maker_deleted: { makerPart: `/api/company/${world.maker}/`, ...files },
      supplier_deleted: { supplierPart: SUPPLIER },
      maker_role_lost: { makerPart: `/api/company/${world.maker}/` },
      supplier_role_lost: { supplierPart: SUPPLIER },
      part_unpurchaseable: { makerPart: PART, supplierPart: PART },
      made_maker_part_deleted: { supplierPart: made, ...files },
      datasheet_added: { datasheet: FILES, book: FILES },
    }
    return reads[change]?.[step] ?? null
  }

  /** What each conflict needs to have happened. */
  const CAUSES: Partial<Record<SupportedConflictReason, readonly Change[]>> = {
    existing_value_changed: ['value_edited', 'value_matched'],
    // A deleted Part takes its parameters too, and their list then reads empty, not refused
    // (`GenericRelation` in InvenTree/models.py; `ParameterFilter` in common/api.py).
    parameter_missing: ['value_deleted', 'template_deleted', 'part_deleted'],
    parameter_value_refused: ['choices_changed'],
    parameter_present: ['note_added'],
    part_locked: ['part_locked'],
    part_missing: ['part_deleted'],
    manufacturer_part_present: ['maker_part_added'],
    supplier_part_present: ['supplier_part_added'],
    company_role_missing: ['maker_role_lost', 'supplier_role_lost'],
    part_not_purchaseable: ['part_unpurchaseable'],
    datasheet_present: ['datasheet_added'],
    attachment_parent_missing: ['made_maker_part_deleted'],
    own_record_missing: [
      'value_deleted',
      'template_deleted',
      'part_deleted',
      'maker_deleted',
      'supplier_deleted',
      'made_maker_part_deleted',
    ],
  }
  /** Conflicts found by the reads before a write, so nothing was sent. */
  const FOUND_BEFORE = [
    'existing_value_changed',
    'parameter_missing',
    'parameter_value_refused',
    'parameter_present',
    'part_locked',
    'manufacturer_part_present',
    'supplier_part_present',
    'company_role_missing',
    'part_not_purchaseable',
    'datasheet_present',
  ]
  /** What keeps a manufacturer part from being added, so what goes with it has nothing to name. */
  const MAKER_CONFLICTS = [
    'manufacturer_part_present',
    'company_role_missing',
    'part_not_purchaseable',
  ]
  const DELETIONS: readonly Change[] = [
    'template_deleted',
    'part_deleted',
    'maker_deleted',
    'supplier_deleted',
    'made_maker_part_deleted',
  ]
  const LOST: Partial<Record<Step, string>> = {
    acme: 'manufacturer_create_lost',
    value: 'parameter_update_lost',
    grade: 'parameter_update_lost',
    note: 'parameter_create_lost',
    makerPart: 'manufacturer_part_create_lost',
    supplierPart: 'supplier_part_create_lost',
    datasheet: 'attachment_drop_manufacturerpart',
  }

  const maker = manufacturerPartAddition()
  const note: GapsFill = {
    kind: 'parameter',
    partSubjectId: maker.partSubjectId,
    part: EXISTING_PART,
    template: String(NOTE.template),
    value: NOTE.value,
    expected: { row: null },
  }
  interface Plan {
    changes: ExistingPartChange[]
    fills: GapsFill[]
    steps: readonly Step[]
    /** Whether pages and the book they are from go on the manufacturer part. */
    files?: true
  }
  const PLANS = {
    drafted: {
      changes: runChanges(),
      fills: [],
      steps: ['acme', 'value', 'grade', 'makerPart', 'supplierPart', 'stock'],
    },
    existing: {
      changes: [
        changeOf(HELD.value, '4.7 kΩ'),
        maker,
        suppliedBy(maker, { supplier: String(HELD.supplier) }),
      ],
      fills: [note],
      steps: ['note', 'value', 'makerPart', 'supplierPart', 'stock'],
    },
    placed: {
      changes: [maker],
      fills: [],
      steps: ['makerPart', 'datasheet', 'book', 'stock'],
      files: true,
    },
  } satisfies Record<string, Plan>
  type PlanName = keyof typeof PLANS

  /** Each seed's own event: before the run, or between a step's last read and its write. */
  interface Focus {
    plan: PlanName
    before: Step | 'run'
    event: Event
  }
  const does = (change: Change): Event => ({ kind: 'change', change })
  const loses = (step: Step): Event => ({ kind: 'fault', value: LOST[step]! })
  const at = (plan: PlanName, before: Focus['before'], ...events: Event[]) =>
    events.map((event): Focus => ({ plan, before, event }))
  const FOCUSES: Focus[] = [
    ...at(
      'existing',
      'run',
      does('value_edited'),
      does('value_matched'),
      does('template_deleted'),
      does('note_added'),
      does('part_locked'),
      does('part_deleted'),
      does('maker_part_added'),
      does('supplier_part_added'),
      does('maker_deleted'),
      does('maker_role_lost'),
      does('supplier_role_lost'),
      does('part_unpurchaseable'),
    ),
    ...at('drafted', 'run', does('value_deleted'), does('choices_changed'), { kind: 'stop' }),
    ...at(
      'drafted',
      'value',
      does('value_edited'),
      does('value_deleted'),
      does('part_locked'),
      loses('value'),
      { kind: 'crash' },
    ),
    ...at('drafted', 'grade', does('choices_changed'), does('part_deleted')),
    ...at('existing', 'note', does('part_locked'), does('note_added'), loses('note')),
    ...at('drafted', 'makerPart', does('maker_deleted'), does('maker_part_added')),
    ...at('existing', 'makerPart', does('part_deleted'), loses('makerPart')),
    ...at(
      'drafted',
      'supplierPart',
      does('made_maker_part_deleted'),
      does('supplier_role_lost'),
      does('part_unpurchaseable'),
    ),
    ...at('existing', 'supplierPart', does('supplier_part_added'), loses('supplierPart')),
    ...at(
      'placed',
      'datasheet',
      does('datasheet_added'),
      does('made_maker_part_deleted'),
      loses('datasheet'),
    ),
    ...at('placed', 'book', does('datasheet_added'), { kind: 'crash' }),
  ]
  const REACHED = [
    ...FOUND_BEFORE,
    'part_missing',
    'own_record_missing',
    'dependency_conflict',
    'barred',
    'refused',
    'update_refused',
    'lost',
    'complete',
  ]

  /** A pass over the focuses, and the start of another, which reaches the outcomes it missed. */
  const DEFAULT_SEEDS = FOCUSES.length + 8
  const SEEDS = Number(process.env.EXISTING_PART_SEQUENCE_SEEDS ?? DEFAULT_SEEDS)
  // A wide search runs as several processes, each from its own first seed.
  const FIRST_SEED = Number(process.env.EXISTING_PART_SEQUENCE_FIRST_SEED ?? 1)
  const ATTEMPTS = 6
  const DRAIN_ROUNDS = 24

  type Random = ReturnType<typeof generator>
  class Crash extends Error {}

  /** What happened outside the journal, and what the journal may not go back on. */
  interface World {
    names: Map<string, Step>
    steps: readonly Step[]
    focus: Focus
    focused: boolean
    /** How many requests InvenTree had received when each change was made. */
    changes: Map<Change, number>
    maker: string | null
    madeMakerPart: string | null
    stopping: boolean
    final: Map<string, string>
    reached: Set<string>
  }

  const pathOf = (path: string) => path.split('?')[0]!
  const stateOf = (states: SupportedState[], world: World, step: Step) =>
    states.find((item) => world.names.get(item.operationKey) === step)!

  function offered(states: SupportedState[], recoveryRequired: boolean) {
    return states.flatMap((state) => {
      const { recovery_action: action } = supportedEffectResultState(
        state,
        { inactive: true, recoveryRequired },
        states,
      )
      return action ? [{ key: state.operationKey, action, state }] : []
    })
  }

  /** Whether InvenTree still has what a change needs; null when someone can't make it. */
  function possible(change: Change, world: World) {
    const done = (...changes: Change[]) => changes.some((each) => world.changes.has(each))
    if (done(change, 'part_deleted')) {
      return false
    }
    switch (change) {
      case 'value_edited':
      case 'value_matched':
      case 'value_deleted':
        return !done('value_deleted', 'template_deleted')
      // InvenTree refuses anyone a company part without the role, or of a Part it can't buy.
      case 'maker_part_added':
        return (
          world.maker !== null && !done('maker_deleted', 'maker_role_lost', 'part_unpurchaseable')
        )
      case 'maker_deleted':
        return world.maker !== null
      case 'maker_role_lost':
        return world.maker !== null && !done('maker_deleted')
      case 'supplier_part_added':
        return !done('supplier_deleted', 'supplier_role_lost', 'part_unpurchaseable')
      case 'supplier_role_lost':
        return !done('supplier_deleted')
      case 'made_maker_part_deleted':
        return world.madeMakerPart !== null && !done('maker_deleted')
      case 'datasheet_added':
        return world.madeMakerPart !== null && !done('maker_deleted', 'made_maker_part_deleted')
      default:
        return true
    }
  }

  async function make(f: FourthEffects, change: Change, world: World) {
    const { fake, db } = f.fixture
    const part = Number(EXISTING_PART)
    const value = String(HELD.value.pk)
    switch (change) {
      case 'value_edited':
        return fake.changeOwnRecord('parameter', value)
      case 'value_matched':
        return db.pool.query("UPDATE fake_match_parameter SET data = '4.7 kΩ' WHERE pk = $1", [
          value,
        ])
      case 'value_deleted':
        return fake.deleteOwnRecord('parameter', value)
      case 'template_deleted':
        return fake.deleteCatalogue('template', String(HELD.value.template))
      case 'choices_changed':
        return db.pool.query("UPDATE fake_template SET choices = 'Industrial' WHERE pk = $1", [
          HELD.grade.template,
        ])
      case 'note_added':
        return fake.seedMatch({
          parameters: [
            {
              pk: 5590,
              template: NOTE.template,
              data: 'Tube',
              model_type: 'part',
              model_id: part,
            },
          ],
        })
      case 'part_locked':
        return fake.lockPart(EXISTING_PART)
      case 'part_deleted':
        return fake.deletePart(EXISTING_PART)
      case 'maker_part_added':
        return fake.seedMatch({
          manufacturerParts: [
            {
              pk: 5591,
              part,
              mpn: 'OTHER',
              manufacturer: Number(world.maker),
              manufacturer_name: world.focus.plan === 'drafted' ? 'Acme' : 'Intel',
            },
          ],
        })
      case 'supplier_part_added':
        return fake.seedMatch({
          supplierParts: [
            { pk: 5592, part, sku: 'OTHER', supplier: HELD.supplier, supplier_name: 'DigiKey' },
          ],
        })
      case 'maker_deleted':
        return fake.deleteCatalogue('company', world.maker!)
      case 'supplier_deleted':
        return fake.deleteCatalogue('company', String(HELD.supplier))
      case 'supplier_role_lost':
        return fake.setCompanyRoles(String(HELD.supplier), { manufacturer: true, supplier: false })
      case 'maker_role_lost':
        return fake.setCompanyRoles(world.maker!, { manufacturer: false, supplier: true })
      case 'part_unpurchaseable':
        return fake.setPurchaseable(EXISTING_PART, false)
      case 'made_maker_part_deleted':
        return fake.deleteOwnRecord('manufacturer', world.madeMakerPart!)
      case 'datasheet_added':
        return fake.seedMatch({
          attachments: [
            {
              pk: 5593,
              model_type: 'manufacturerpart',
              model_id: Number(world.madeMakerPart),
              attachment: '/media/attachments/other.pdf',
              comment: 'Datasheet',
            },
          ],
        })
    }
  }

  async function land(f: FourthEffects, runId: string, event: Event, world: World) {
    if (event.kind === 'fault') {
      await f.fixture.fake.fault(event.value)
    } else if (event.kind === 'change') {
      await learnPks(f, runId, world)
      if (possible(event.change, world)) {
        world.changes.set(event.change, (await f.requests()).length)
        await make(f, event.change, world)
      }
    } else if (event.kind === 'stop') {
      world.stopping = true
    } else if (event.kind === 'cancel') {
      await transaction(f.fixture.db.pool, (client) =>
        cancelRun(client, runId, f.fixture.identity.actor),
      ).catch(() => undefined)
    } else {
      throw new Crash('crash')
    }
  }

  /** The PKs of what the run has made so far, which others can then change too. */
  async function learnPks(f: FourthEffects, runId: string, world: World) {
    const states = await f.states(runId)
    const made = (step: Step) =>
      world.steps.includes(step) ? (stateOf(states, world, step).remotePks[0] ?? null) : null
    world.maker ??= made('acme')
    world.madeMakerPart ??= made('makerPart')
  }

  function anyEvent(random: Random, { focus }: World): Event {
    const files = focus.plan === 'placed'
    if (random.chance(0.55)) {
      const changes = Object.keys(EVERY_CHANGE) as Change[]
      return does(random.pick(files ? FILE_CHANGES : changes.filter((c) => c !== FILE_CHANGES[0]))!)
    }
    if (random.chance(0.6)) {
      const reads = ['mapping_unavailable', 'read_unavailable', 'list_count_ahead']
      const { datasheet, ...others } = LOST
      const lost = files
        ? [LOST.makerPart, datasheet, 'attachment_wrong_bytes']
        : Object.values(others)
      const faults = random.chance(0.6) ? reads : ['none', ...lost]
      return { kind: 'fault', value: random.pick(faults)! }
    }
    return { kind: random.pick(['cancel', 'stop', 'crash'] as const)! }
  }
  const EVERY_CHANGE: Record<Change, true> = {
    value_edited: true,
    value_matched: true,
    value_deleted: true,
    template_deleted: true,
    choices_changed: true,
    note_added: true,
    part_locked: true,
    part_deleted: true,
    maker_part_added: true,
    supplier_part_added: true,
    maker_deleted: true,
    supplier_deleted: true,
    maker_role_lost: true,
    supplier_role_lost: true,
    part_unpurchaseable: true,
    made_maker_part_deleted: true,
    datasheet_added: true,
  }
  /** What others can do to a manufacturer part that gets files, theirs first. */
  const FILE_CHANGES: Change[] = [
    'datasheet_added',
    'made_maker_part_deleted',
    'maker_part_added',
    'maker_deleted',
    'maker_role_lost',
    'part_deleted',
    'part_unpurchaseable',
  ]

  function callEvent(random: Random, sending: Step | undefined, world: World): Event | null {
    // After the last check and before the write: the gap no read can close.
    if (sending === world.focus.before && !world.focused) {
      world.focused = true
      return world.focus.event
    }
    // Mostly quiet until then, so that most sequences reach it.
    return random.chance(world.focused ? 0.95 : 0.99) ? null : anyEvent(random, world)
  }

  function describeEvent(event: Event) {
    if (event.kind === 'change') {
      return event.change
    }
    return event.kind === 'fault' ? `fault=${event.value}` : event.kind
  }

  /**
   * Every write is sent at most once, after a read since the last write showed nothing in its way:
   * a change someone made before that read is never written over or added beside.
   */
  async function assertSends(f: FourthEffects, states: SupportedState[], world: World) {
    const requests = await f.requests()
    const isWrite = ({ method, path }: { method: string; path: string }) =>
      method !== 'GET' && !path.startsWith('/api/barcode/')
    for (const step of world.steps) {
      const own = WRITES[step]
      const sends = requests.flatMap((sent, index) =>
        sent.method === own.method &&
        pathOf(sent.path) === own.path &&
        (!own.comment || sent.body.includes(`\r\n\r\n${own.comment}\r\n`))
          ? [index]
          : [],
      )
      assert.isAtMost(sends.length, 1, `${step} is sent once`)
      const { certainty, conflict } = stateOf(states, world, step)
      // A crash before the send can't be told from a lost reply, so the row settles it: the planned
      // value counts as this run's, though someone else set it.
      const matched = step === 'value' && world.changes.has('value_matched')
      assert.ok(certainty !== 'confirmed' || sends.length === 1 || matched, `${step} was sent`)
      const [sent] = sends
      if (sent === undefined) {
        continue
      }
      assert.notInclude(FOUND_BEFORE, conflict, `${step} was never sent`)
      const lastWrite = requests.slice(0, sent).findLastIndex(isWrite)
      for (const [change, madeAt] of world.changes) {
        const wanted = readOf(change, step, world)
        if (!wanted || madeAt > sent) {
          continue
        }
        const read = requests
          .slice(0, sent)
          .findLastIndex(({ method, path }) => method === 'GET' && pathOf(path) === wanted)
        assert.isAbove(read, lastWrite, `${step} reads ${wanted} before it is sent`)
        assert.isAbove(madeAt, read, `${step} is not sent after InvenTree showed ${change}`)
      }
    }
  }

  /**
   * After every step:
   * - the sends of `assertSends`;
   * - a conflict needs its cause, and its page's record is the one someone else made;
   * - only a conflict on what it needs rules a supplier part or file out as a dependency, and only
   *   a deletion bars anything as deleted; neither is offered again;
   * - a confirmed, settled or barred effect stays so;
   * - a run holds at most one unknown effect, which leaves it requiring recovery. With one record
   *   attributed it offers a check, and without one it offers nothing.
   */
  async function invariants(f: FourthEffects, runId: string, world: World) {
    const states = await f.states(runId)
    await learnPks(f, runId, world)
    await assertSends(f, states, world)
    const required = (await f.snapshot(runId)).state === 'recovery_required'
    const choices = offered(states, required)
    for (const state of states) {
      const step = world.names.get(state.operationKey)
      const now =
        state.conflict ??
        (state.targetDeleted ? 'barred' : undefined) ??
        (state.dependencyConflict ? 'dependency_conflict' : undefined) ??
        (state.certainty === 'confirmed' ? 'confirmed' : undefined)
      const before = world.final.get(state.operationKey)
      assert.ok(before === undefined || before === now, `${state.kind} stays ${before}, not ${now}`)
      if (now) {
        world.final.set(state.operationKey, now)
        world.reached.add(now)
      }
      if (state.conflict && step) {
        const causes = CAUSES[state.conflict] ?? []
        assert.ok(
          causes.some((cause) => world.changes.has(cause)),
          `${step} has a cause for ${state.conflict}`,
        )
      }
      if (state.conflict === 'company_role_missing') {
        const lost = step === 'makerPart' ? 'maker_role_lost' : 'supplier_role_lost'
        assert.ok(world.changes.has(lost), `${step}'s own company lost its role`)
      }
      if (state.conflict?.endsWith('_part_present')) {
        assert.strictEqual(state.existingRecord?.value, 'OTHER')
      }
      if (state.targetDeleted) {
        assert.ok(DELETIONS.some((change) => world.changes.has(change)))
      }
      if (state.dependencyConflict) {
        const needed = stateOf(states, world, 'makerPart').conflict
        const pages = step === 'book' ? stateOf(states, world, 'datasheet').conflict : null
        assert.include(['supplierPart', 'datasheet', 'book'], step)
        assert.ok(pages || MAKER_CONFLICTS.includes(needed!), `${step} needs what conflicted`)
      }
      if (state.targetDeleted || state.dependencyConflict || state.conflict) {
        assert.ok(!choices.some((choice) => choice.key === state.operationKey), `${step} is over`)
      }
      if (state.certainty === 'unknown' && step && !state.conflict) {
        world.reached.add(await unknownKind(f, state))
      }
    }
    const unknowns = states.filter((state) => state.certainty === 'unknown')
    assert.isAtMost(unknowns.length, 1, 'a run holds at most one unknown effect')
    assert.strictEqual(required, unknowns.length === 1)
    const [unknown] = unknowns
    if (unknown && unknown.kind !== 'link_stock_barcode') {
      assert.strictEqual(
        choices.find((choice) => choice.key === unknown.operationKey)?.action,
        unknown.remotePks.length === 1 ? 'verify_effect' : undefined,
        'only an attributed unknown is offered its check',
      )
    }
    return states
  }

  /** Whether an unknown write was refused, a create's or an update's, or its reply was lost. */
  async function unknownKind(f: FourthEffects, state: SupportedState) {
    if (state.rejected) {
      return 'refused'
    }
    const { rows } = await f.fixture.db.pool.query(
      'SELECT status FROM executor_supported_result WHERE intent_id = $1',
      [state.createIntentId],
    )
    return rows[0]?.status === 400 ? 'update_refused' : 'lost'
  }

  const describeStates = (states: SupportedState[]) =>
    states
      .map((state) => {
        const barred = state.targetDeleted ? '/barred' : ''
        const held = state.dependencyConflict ? '/dependency' : ''
        return `${state.kind}:${state.certainty}/${state.verification}/${state.conflict}${barred}${held}`
      })
      .join(' ')

  async function attempt(
    f: FourthEffects,
    runId: string,
    recoveryIds: string[],
    world: World,
    random: Random,
    log: string[],
  ) {
    world.stopping = false
    try {
      await f.apply(runId, {
        recoveryIds,
        stopped: () => world.stopping,
        checkpoint: async (phase, request, intentId) => {
          let sending: Step | undefined
          if (phase === 'intent_committed' && request === 'create') {
            const own = (await f.states(runId)).find((state) => state.createIntentId === intentId)
            sending = own && world.names.get(own.operationKey)
          }
          const event = callEvent(random, sending, world)
          if (event) {
            log.push(`  ${phase}/${request} ${sending ?? ''}: ${describeEvent(event)}`)
            await land(f, runId, event, world)
          }
        },
      })
    } catch (error) {
      if (error instanceof chai.AssertionError) {
        throw error
      }
      log.push(`  stopped: ${(error as Error).message}`)
    }
    world.stopping = false
    await f.fixture.fake.fault('none')
  }

  /** Selects what the run offers, one at a time, until nothing it offers changes anything. */
  async function follow(f: FourthEffects, runId: string, world: World, log: string[]) {
    const tried = new Set<string>()
    for (let round = 0; round < DRAIN_ROUNDS; round += 1) {
      const states = await f.states(runId)
      const choices = offered(states, (await f.snapshot(runId)).state === 'recovery_required')
      const facts = describeStates(states)
      const open = choices.find(({ key, action, state }) => {
        const useful =
          action !== 'verify_effect' ||
          state.certainty === 'unknown' ||
          ![null, 'matches'].includes(state.verification)
        return useful && !tried.has(`${key} ${action} ${facts}`)
      })
      if (!open) {
        break
      }
      tried.add(`${open.key} ${open.action} ${facts}`)
      log.push(`drain: ${open.action} ${world.names.get(open.key)}`)
      await f.apply(runId, { recoveryIds: [await f.recover(runId, open.key, open.action)] })
      await invariants(f, runId, world)
    }
    return invariants(f, runId, world)
  }

  /**
   * Once events stop, following what the run offers ends it: every effect is confirmed, settled or
   * barred. What can still hold it is an unknown with no attributed record (#1244), or an attributed
   * value that isn't the one sent.
   */
  async function drain(f: FourthEffects, runId: string, world: World, log: string[]) {
    let states = await follow(f, runId, world, log)
    const attributed = () =>
      states.find((state) => state.certainty === 'unknown' && state.remotePks.length === 1)
    for (let left = attributed(); left; left = attributed()) {
      // TODO(#1328): a value that isn't the one sent settles only once its row is deleted.
      // TODO(#1417): so does an update InvenTree refused, whose check can never find its value.
      const step = world.names.get(left.operationKey)!
      assert.include(['value', 'grade'], step)
      log.push(`drain: delete ${step}, ${await unknownKind(f, left)}`)
      world.changes.set('value_deleted', (await f.requests()).length)
      await f.fixture.fake.deleteOwnRecord('parameter', left.remotePks[0]!)
      states = await follow(f, runId, world, log)
      assert.notStrictEqual(
        attributed()?.operationKey,
        left.operationKey,
        'its deletion settles it',
      )
    }
    log.push(`drained -> ${(await f.snapshot(runId)).state} ${describeStates(states)}`)
    const unknown = states.find((state) => state.certainty === 'unknown')
    const waiting = offered(states, false).filter((choice) => choice.action === 'resume_effect')
    if (!unknown) {
      assert.isEmpty(
        waiting.map(({ key }) => world.names.get(key) ?? key),
        'whatever is offered is sent, settled or barred',
      )
    }
    if (states.every((state) => state.certainty === 'confirmed')) {
      world.reached.add('complete')
    }
    const refusal = await laterRun(f).then(
      () => null,
      (error: Error) => error.message,
    )
    log.push(`later round: ${refusal ?? 'accepted'}`)
    assert.strictEqual(refusal !== null, unknown !== undefined, 'only an unknown refuses it')
  }

  /** The files of a plan that has any, kept as the approval would name them. */
  async function filesOf(f: FourthEffects, { files }: Plan) {
    if (!files) {
      return { evidence: [], manufacturerDatasheets: [] }
    }
    const book = await f.seedVersion('application/pdf', Buffer.from('%PDF-1.7\n% data book'))
    const source = { evidence: book.evidenceId, version: book.versionId, digest: book.blobDigest }
    const cut = await seedPages(f.fixture, f.capture.batch.id, source)
    const file = { versionId: cut.version, blobDigest: cut.digest, byteSize: cut.byteSize }
    const pages = cutFrom(book, file, cut.recipeDigest)
    return { evidence: [pages, book], manufacturerDatasheets: placed('added', pages, book) }
  }

  function namesOf({ changes, fills }: Plan, files: ManufacturerDatasheet[], stock: string) {
    const names = new Map<string, Step>([[stock, 'stock']])
    for (const change of changes) {
      const key = existingPartChangeKey(change)
      if (change.kind === 'parameter_change') {
        names.set(key, change.template === String(HELD.value.template) ? 'value' : 'grade')
      } else {
        names.set(key, change.kind === 'add_manufacturer_part' ? 'makerPart' : 'supplierPart')
      }
    }
    for (const fill of fills) {
      names.set(gapsFillKey(fill), 'note')
    }
    for (const file of files) {
      names.set(
        manufacturerDatasheetKey(file),
        file.document === 'datasheet' ? 'datasheet' : 'book',
      )
    }
    return names.set(catalogueCreateKey(DRAFTS.acme), 'acme')
  }

  async function sequence(seed: number) {
    const random = generator(seed)
    const log: string[] = []
    const f = await existingPartFixture()
    try {
      await f.fixture.fake.seedCatalogue({ templates: [{ pk: NOTE.template, name: 'Package' }] })
      const focus = FOCUSES[(seed - 1) % FOCUSES.length]!
      const plan: Plan = PLANS[focus.plan]
      const stock = f.stock('a')
      const files = await filesOf(f, plan)
      const { runId } = await f.reserve({
        operations: [stock],
        existingPartChanges: plan.changes,
        gapsFills: plan.fills,
        catalogue: changesCatalogue(plan.changes),
        ...files,
      })
      const world: World = {
        names: namesOf(plan, files.manufacturerDatasheets, stock.operationKey),
        steps: plan.steps,
        focus,
        focused: false,
        changes: new Map(),
        maker: focus.plan === 'drafted' ? null : String(HELD.maker),
        madeMakerPart: null,
        stopping: false,
        final: new Map(),
        reached: new Set(),
      }
      log.push(`focus: ${focus.plan} ${focus.before} ${describeEvent(focus.event)}`)
      if (focus.before === 'run' && focus.event.kind === 'change') {
        world.focused = true
        await land(f, runId, focus.event, world)
      }
      for (let round = 0; round < ATTEMPTS; round += 1) {
        let recoveryIds: string[] = []
        if (round > 0) {
          const required = (await f.snapshot(runId)).state === 'recovery_required'
          const choices = offered(await f.states(runId), required)
          if (!choices.length) {
            break
          }
          const resume = choices.find(({ action }) => action === 'resume_effect')
          const choice = resume && random.chance(0.8) ? resume : random.pick(choices)!
          log.push(`attempt ${round}: ${choice.action} ${world.names.get(choice.key)}`)
          recoveryIds = [await f.recover(runId, choice.key, choice.action)]
          // Selected while the record was as sent, and dispatched after it changed.
          if (random.chance(required ? 0.4 : 0.15)) {
            const event = anyEvent(random, world)
            log.push(`  idle: ${describeEvent(event)}`)
            if (event.kind !== 'crash') {
              await land(f, runId, event, world)
            }
          }
        }
        await attempt(f, runId, recoveryIds, world, random, log)
        log.push(`  -> ${describeStates(await invariants(f, runId, world))}`)
      }
      // An interrupted attempt keeps its source reserved until the operator's next one ends.
      const required = (await f.snapshot(runId)).state === 'recovery_required'
      const [choice] = offered(await f.states(runId), required)
      const last = choice ? [await f.recover(runId, choice.key, choice.action)] : []
      await f.apply(runId, { recoveryIds: last }).catch((error: Error) => {
        // Nothing was left to do: a settled run no longer owns its source.
        assert.strictEqual(error.message, 'source_not_owned')
      })
      await drain(f, runId, world, log)
      // A second value for a template, sent just after someone else's, has no recorded reply.
      await assertModelled(f, runId, ['parameter_repeated'])
      if (process.env.EXISTING_PART_SEQUENCE_TRACE) {
        console.log(`seed ${seed} reached ${[...world.reached].sort().join()}:\n${log.join('\n')}`)
      }
      return world.reached
    } catch (error) {
      assert.fail(`seed ${seed}: ${log.join('\n')}\n${(error as Error).stack}`)
    } finally {
      await f.dispose()
    }
  }

  test(
    'seeded sequences send each change once, and never over what InvenTree had shown',
    { timeout: 900000 },
    async () => {
      const reached = new Set<string>()
      for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
        for (const outcome of await sequence(seed)) {
          reached.add(outcome)
        }
      }
      if (FIRST_SEED === 1 && SEEDS >= DEFAULT_SEEDS) {
        assert.deepEqual(
          REACHED.filter((outcome) => reached.has(outcome)),
          REACHED,
          'the default seeds reach every outcome',
        )
      }
    },
  )
})
