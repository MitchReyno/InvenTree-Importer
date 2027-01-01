import { Refusal } from '#/errors/refusal.ts'
import { assert, chai, describe, test } from 'vitest'
import { lotStockSelections } from '@invimport/contracts'
import { sha256 } from '#/digest.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { linkEffectKey, noteEffectKey, tagsEffectKey } from '#/execution/effects/stock-steps.ts'
import { noteHtml } from '#/inventory/note-html.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { generator } from '#test/support/continuation.ts'
import { answerUnknowns } from '#test/support/create-answers.ts'
import { STOCK_DETAILS } from '#test/support/created-part.ts'
import { fifthEffectsFixture, keyHash, type FourthEffects } from '#test/support/fourth-effects.ts'
import { PART_ATTACHMENT_PNG } from '#test/support/part-attachment.ts'
import { partEffect } from '#test/support/part-effects.ts'
import { reserveWithFiles } from '#test/support/record-files-sent.ts'
import type { RecordFileModel } from './model.ts'
import { selectFileBytes } from './record-files.repository.ts'
import { latestFiles, sendOrder, type JournalledFile } from './record-files.service.ts'

useSystemClock()

/**
 * Two rounds of one source whose effects and provenance files go wrong. As in the runner, one of
 * the two is sent at a time, and events land between any two requests of either.
 */
describe('record-files-sequence', () => {
  type Event =
    | { kind: 'fault'; value: string }
    /** The second round is approved; the runner then stops the files for it, or not yet. */
    | { kind: 'approve' }
    /** One record's files, or every download, fail from now on, whatever else passes. */
    | { kind: 'stick'; value: Stuck }
    | { kind: 'review_edit' | 'delete_stock' | 'stop' | 'crash' }

  type Stuck = RecordFileModel | 'downloads'

  const TAGS = ['NOS', 'shelf 3']
  const FILE_FAULTS = [
    'attachment_drop_stockitem',
    'attachment_drop_part',
    'attachment_refused_stockitem',
    'attachment_refused_kept_stockitem',
    'attachment_large_404',
    'read_unavailable',
    'own_read_forbidden',
    '',
  ]
  /** How the first upload goes wrong. */
  const FOCUSES = [
    'attachment_drop',
    'attachment_refused',
    'attachment_refused_kept',
    'downloads',
    'crash',
    'approve',
    'stop',
    'stick',
  ] as const
  type Focus = (typeof FOCUSES)[number]
  /** What goes wrong with the first line's note as it is sent; each seed takes the next. */
  const NOTE_FAULTS = ['stock_note_lost', 'reject_stock_note', ''] as const
  const EFFECT_FAULTS = [
    'drop_response',
    'stock_tags_lost',
    'link_lost',
    'attachment_drop',
    'reject_stock_tags',
    'read_unavailable',
    '',
  ]
  const REACHED = [
    'approved while sending',
    'attached',
    'crashed',
    'deleted',
    'found after a lost reply',
    'gave way',
    'got past a record that always fails',
    'not settled',
    'refused',
    'said a note was not made',
    'said a note was not sent',
    'said a note was refused',
    'said a note was written',
    'said a step was not sent',
    'sent again',
    'told of a later step',
  ]
  const DEFAULT_SEEDS = 12
  const SEEDS = Number(process.env.FILE_SEQUENCE_SEEDS ?? DEFAULT_SEEDS)
  // A wide search runs as several processes, each from its own first seed.
  const FIRST_SEED = Number(process.env.FILE_SEQUENCE_FIRST_SEED ?? 1)
  const TURNS = 10
  const DRAIN_TURNS = 24

  type Random = ReturnType<typeof generator>
  interface Round extends Awaited<ReturnType<typeof reserveWithFiles>> {
    lot: 'a' | 'b'
    applied: boolean
    /** Its last sending tried everything it owed. */
    tried: boolean
  }
  class Crash extends Error {}

  /** What happened outside the journal, and the attempt's stop signal. */
  interface World {
    rounds: Round[]
    /** The round whose files are being sent. */
    sending: Round | null
    /** How the first upload goes wrong; each seed takes the next. */
    focus: Focus | null
    noteFault: (typeof NOTE_FAULTS)[number]
    /** The effects' journal when the sending began, or since the last event that changes it. */
    journal: string
    /** Each kept file's bytes as first read. */
    kept: Map<string, string>
    edits: number
    /** What always fails, once something does. */
    stuck: Stuck | null
    stopping: boolean
    reached: Set<string>
  }

  interface Document {
    record: { pk: string }
    import: { run_id: string }
    follows_sha256?: string
    changes: {
      step: string
      outcome: string
      pk?: string
      may_have_been_sent?: true
      values: { text?: string }
    }[]
  }

  const EFFECT_TABLES = [
    'executor_source',
    'executor_run',
    'executor_approval',
    'executor_target_claim',
    'executor_record_identity',
    'executor_supported_operation',
    'executor_supported_recovery',
    'executor_supported_intent',
    'executor_supported_result',
    'executor_supported_effect',
    'executor_supported_assessment',
    'executor_supported_conflict',
  ]

  /** Every row the effects, their source and their claims hold. */
  async function journal(f: FourthEffects) {
    const parts = EFFECT_TABLES.map(
      (table) =>
        `SELECT '${table}' AS name, md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS rows FROM ${table} t`,
    )
    const { rows } = await f.fixture.db.pool.query(parts.join(' UNION ALL '))
    return JSON.stringify(rows)
  }

  /** Approves the second round, unless the first still holds the source. */
  async function approveSecond(f: FourthEffects, world: World) {
    if (world.rounds.length > 1) {
      return false
    }
    try {
      const round = await reserveWithFiles(f, { operations: [f.stock('b')] })
      world.rounds.push({ ...round, lot: 'b', applied: false, tried: false })
      return true
    } catch (error) {
      if (error instanceof Refusal && error.code === 'source_reserved') {
        return false
      }
      throw error
    }
  }

  /** The operator edits the first round's lot: its approved plan and what it knew stay as they were. */
  async function reviewEdit(capture: FourthEffects['capture'], edits: number) {
    const { batch: held } = lotStockSelections(capture.batch.stock, capture.a.id)
    await capture.edit({
      kind: 'lot',
      id: capture.a.id,
      stock: { batch: { mode: 'set', value: `edited ${edits}` }, base: { batch: held } },
    })
  }

  /** The bytes a file was kept with. */
  async function bytesOf(f: FourthEffects, id: string) {
    const [stored] = await selectFileBytes(f.fixture.db.pool, id)
    return stored.fileBytes!
  }

  async function land(f: FourthEffects, step: Event, world: World) {
    const { fake } = f.fixture
    switch (step.kind) {
      case 'fault':
        return fake.fault(step.value)
      case 'approve':
        if (!(await approveSecond(f, world))) {
          return
        }
        world.journal = await journal(f)
        if (world.sending) {
          world.stopping = true
          world.reached.add('approved while sending')
        }
        return
      case 'stick':
        world.stuck = step.value
        return
      case 'review_edit':
        world.edits += 1
        return reviewEdit(f.capture, world.edits)
      case 'delete_stock': {
        const [item] = await fake.items()
        return item && fake.deleteItem(item.pk)
      }
      case 'stop':
        world.stopping = true
        return
      case 'crash':
        world.reached.add('crashed')
        throw new Crash('crash')
    }
  }

  function anyEvent(random: Random, sending: boolean): Event {
    if (random.chance(0.5)) {
      return { kind: 'fault', value: random.pick(sending ? FILE_FAULTS : EFFECT_FAULTS)! }
    }
    if (random.chance(0.1)) {
      return { kind: 'stick', value: random.pick(['part', 'stockitem', 'downloads'] as const)! }
    }
    const kinds = ['approve', 'review_edit', 'stop', 'stop', 'crash', 'crash'] as const
    return random.chance(0.08) ? { kind: 'delete_stock' } : { kind: random.pick(kinds)! }
  }

  /** The provenance files InvenTree was sent, in order, with their place among its requests. */
  async function uploads(f: FourthEffects) {
    return (await f.fixture.fake.records()).flatMap(({ method, path, body }, at) => {
      const found =
        method === 'POST' && path === '/api/attachment/'
          ? /filename="(provenance-[^"]+)"[^]*?\r\n\r\n([^]*?)\r\n--/.exec(body.toString('utf8'))
          : null
      return found ? [{ at, name: found[1]!, text: found[2]! }] : []
    })
  }

  const isWritten = (state: SupportedState) =>
    state.certainty === 'confirmed' && state.conflict === null && !state.rejected

  /** The file the last request was for. */
  const lastTried = (files: readonly JournalledFile[]) =>
    files.toSorted((a, b) => Number((a.lastTried ?? 0n) - (b.lastTried ?? 0n))).at(-1)!

  /** A file about to be sent says of each step what the journal and InvenTree say of it now. */
  async function assertTrue(
    f: FourthEffects,
    round: Round,
    world: World,
    latest: JournalledFile,
    files: readonly JournalledFile[],
  ) {
    const { fake } = f.fixture
    const said = JSON.parse((await bytesOf(f, latest.id)).toString('utf8')) as Document
    assert.strictEqual(said.import.run_id, round.runId)
    assert.strictEqual(said.record.pk, latest.recordPk)
    const states = await f.states(round.runId)
    const [item] = (await fake.items()).filter(
      ({ pk }) => latest.recordModel === 'stockitem' && pk === said.record.pk,
    )
    const [tags, link, note] = [tagsEffectKey, linkEffectKey, noteEffectKey].map((key) =>
      key(f.capture[round.lot].id),
    )
    for (const change of said.changes) {
      const state = states.find(({ operationKey }) => operationKey === change.step)!
      assert.notStrictEqual(state.certainty, 'unknown', 'no file tells of an unknown step')
      assert.strictEqual(change.outcome === 'written', isWritten(state), change.step)
      if (change.outcome === 'not_sent') {
        world.reached.add('said a step was not sent')
      }
      if (item && change.step === tags && !change.may_have_been_sent) {
        const held = await fake.itemTags(item.pk)
        assert.sameMembers(held, change.outcome === 'written' ? TAGS : [])
      }
      if (change.step === note) {
        world.reached.add(`said a note was ${change.outcome.replace('_', ' ')}`)
        assert.strictEqual(change.values.text, STOCK_DETAILS.notes)
        // The operator may say a note InvenTree has was not made.
        if (item && change.outcome !== 'not_made') {
          const written = { pk: Number(change.pk), content: noteHtml(STOCK_DETAILS.notes!) }
          assert.deepEqual(
            (await fake.notes()).map(({ pk, content }) => ({ pk, content })),
            change.outcome === 'written' ? [written] : [],
          )
        }
      }
      if (item && change.step === link && change.outcome === 'written') {
        assert.strictEqual(item.barcode_hash, keyHash(f.stock(round.lot).barcode))
      }
    }
    const earlier = files
      .slice(0, files.indexOf(latest))
      .findLast((file) => file.recordModel === latest.recordModel && file.state.maybeSent)
    assert.strictEqual(said.follows_sha256, earlier?.fileDigest.toString('hex'))
    if (earlier) {
      world.reached.add('told of a later step')
    }
  }

  /**
   * After every step:
   * - a kept file's bytes never change, and each upload is one of those files, whole;
   * - no file is sent a second time without a list of its record's attachments between;
   * - InvenTree holds a file once at most;
   * - sending files changes nothing of the effects, their source or their claims.
   */
  async function invariants(f: FourthEffects, world: World) {
    const files = (await Promise.all(world.rounds.map((round) => round.files()))).flat()
    const texts = new Map<string, string>()
    for (const file of files) {
      const bytes = await bytesOf(f, file.id)
      texts.set(file.name, bytes.toString('utf8'))
      const hash = sha256(bytes).toString('hex')
      assert.strictEqual(hash, file.fileDigest.toString('hex'))
      assert.strictEqual(world.kept.get(file.id) ?? hash, hash, 'a kept file never changes')
      world.kept.set(file.id, hash)
      const { reason } = file.state
      if (reason === null) {
        world.reached.add('attached')
      } else if (reason === 'refused' || reason === 'record_deleted') {
        world.reached.add(reason === 'refused' ? 'refused' : 'deleted')
      }
    }
    const records = await f.fixture.fake.records()
    const last = new Map<string, number>()
    for (const { at, name, text } of await uploads(f)) {
      const file = files.find((each) => each.name === name)
      assert.strictEqual(text, texts.get(name), 'an upload is a kept file')
      const before = last.get(name)
      if (before !== undefined) {
        const listed = records
          .slice(before, at)
          .some(
            ({ method, path }) =>
              method === 'GET' &&
              path.startsWith('/api/attachment/?') &&
              path.includes(`model_id=${file!.recordPk}`),
          )
        assert.isTrue(listed, 'a file is looked for before it is sent again')
        world.reached.add('sent again')
      }
      last.set(name, at)
    }
    // A second copy has another name, since the first one's is taken.
    const { rows } = await f.fixture.db.pool.query(
      `SELECT min(filename) FROM fake_part_attachment WHERE filename LIKE 'provenance-%'
       GROUP BY model_type, part, bytes HAVING count(*) > 1`,
    )
    assert.deepEqual(rows, [], 'InvenTree holds a file once at most')
    if (world.sending) {
      assert.strictEqual(await journal(f), world.journal, 'files change nothing of the effects')
    }
  }

  function offered(states: SupportedState[], recoveryRequired: boolean) {
    return states.flatMap((state) => {
      const { recovery_action: action } = supportedEffectResultState(
        state,
        { inactive: true, recoveryRequired },
        states,
      )
      const useful = action !== 'verify_effect' || state.certainty === 'unknown'
      return action && useful ? [{ key: state.operationKey, action }] : []
    })
  }

  async function recoveriesOf(f: FourthEffects, { runId }: Round) {
    const required = (await f.snapshot(runId)).state === 'recovery_required'
    return offered(await f.states(runId), required)
  }

  /** Whether each round is applied and has nothing to resume or attach. */
  async function nothingLeft(f: FourthEffects, world: World) {
    for (const round of world.rounds) {
      const files = await round.files()
      const latest = latestFiles(files)
      const over =
        round.applied && (latest.length ? latest.every((file) => file.state.over) : round.tried)
      if (!over || (await recoveriesOf(f, round)).length) {
        return false
      }
    }
    return true
  }

  /** Whether an intent is the first round's note. */
  async function sendsNote(f: FourthEffects, { rounds: [first] }: World, intentId?: string) {
    const note = noteEffectKey(f.capture.a.id)
    return (await f.states(first!.runId)).some(
      (state) => state.operationKey === note && state.createIntentId === intentId,
    )
  }

  /** The checkpoint of one attempt, where events land by chance. */
  function events(f: FourthEffects, world: World, random: Random | null, log: string[]) {
    return async (phase: string, request: string, intentId?: string) => {
      const { sending } = world
      if (!sending && phase === 'intent_committed' && (await sendsNote(f, world, intentId))) {
        log.push(`  note: ${world.noteFault}`)
        return f.fixture.fake.fault(world.noteFault)
      }
      if (sending && phase === 'intent_committed' && request === 'upload') {
        const files = await sending.files()
        const file = lastTried(files)
        await assertTrue(f, sending, world, file, files)
        const { focus } = world
        world.focus = null
        if (focus) {
          log.push(`  ${phase}/${request}: ${focus}`)
          return land(f, focusEvent(focus, file), world)
        }
      }
      if (sending && world.stuck && phase === 'intent_committed') {
        const { recordModel } = lastTried(await sending.files())
        const fault = recordModel === world.stuck ? 'read_unavailable' : ''
        await f.fixture.fake.fault(world.stuck === 'downloads' ? 'attachment_large_404' : fault)
        return
      }
      if (!random || random.chance(sending ? 0.86 : 0.93)) {
        return
      }
      const step = anyEvent(random, sending !== null)
      log.push(`  ${phase}/${request}: ${describeEvent(step)}`)
      await land(f, step, world)
    }
  }

  function focusEvent(focus: Focus, { recordModel }: JournalledFile): Event {
    switch (focus) {
      case 'stick':
        return { kind: focus, value: recordModel }
      case 'crash':
      case 'approve':
      case 'stop':
        return { kind: focus }
      case 'downloads':
        return { kind: 'stick', value: focus }
      default:
        return { kind: 'fault', value: `${focus}_${recordModel}` }
    }
  }

  const describeEvent = (step: Event) =>
    'value' in step ? `${step.kind}=${step.value}` : step.kind

  /** One attempt, whose crash or refusal is part of the sequence. */
  async function attempt(f: FourthEffects, world: World, log: string[], work: () => Promise<void>) {
    world.stopping = false
    try {
      await work()
    } catch (error) {
      if (error instanceof chai.AssertionError) {
        throw error
      }
      log.push(`  stopped: ${(error as Error).message}`)
    }
    await invariants(f, world)
    world.sending = null
  }

  /** The runner's next piece of work: a round that waits comes before files. */
  async function turn(
    f: FourthEffects,
    world: World,
    random: Random,
    log: string[],
    settling = false,
  ) {
    const checkpoint = events(f, world, settling ? null : random, log)
    const options = { checkpoint, stopped: () => world.stopping }
    const waiting = world.rounds.find((round) => !round.applied)
    const round = waiting ?? random.pick(world.rounds)!
    const choice = random.pick(await recoveriesOf(f, round))
    if (waiting || (choice && random.chance(settling ? 1 : 0.55))) {
      log.push(`apply ${round.lot}: ${waiting ? 'start' : choice!.action}`)
      await attempt(f, world, log, async () => {
        const recoveryIds = waiting
          ? []
          : [await f.recover(round.runId, choice!.key, choice!.action)]
        round.applied = true
        round.tried = false
        await f.apply(round.runId, { ...options, recoveryIds })
      })
      return
    }
    log.push(`files ${round.lot}`)
    world.sending = round
    world.journal = await journal(f)
    const before = await round.files()
    await attempt(f, world, log, async () => {
      const { ended } = await round.send(options)
      round.tried = ended === 'sent'
      log.push(`  -> ${ended}`)
      if (ended === 'gave_way') {
        world.reached.add('gave way')
      } else if (ended === 'not_settled') {
        world.reached.add('not settled')
      }
    })
    await checkOrder(round, before, world)
  }

  /**
   * A sending tries files in order of when each was last tried, those never tried first, so a
   * record that always fails holds back no other for more than one try.
   */
  async function checkOrder(round: Round, before: readonly JournalledFile[], world: World) {
    const was = new Map(before.map((file) => [file.id, file]))
    const owed = sendOrder(
      latestFiles(await round.files())
        .filter((file) => !was.get(file.id)?.state.over)
        .map((file) => ({ ...file, lastTried: was.get(file.id)?.lastTried ?? null })),
    )
    const now = new Map((await round.files()).map((file) => [file.id, file]))
    const tried = owed.map(({ id, lastTried: last }) => now.get(id)!.lastTried !== last)
    const attached = owed.map(({ id }) => now.get(id)!.state.reason === null)
    assert.isFalse(
      tried.some((each, index) => each && !tried[index - 1] && index > 0),
      'no file is tried before one tried longer ago',
    )
    if (
      owed.some(
        ({ state }, index) => attached[index] && state.maybeSent && was.has(owed[index]!.id),
      )
    ) {
      world.reached.add('found after a lost reply')
    }
    if (
      world.stuck &&
      owed.some(({ recordModel }, at) => attached[at] && recordModel !== world.stuck)
    ) {
      world.reached.add('got past a record that always fails')
    }
  }

  /** Applies what waits and takes every recovery offered. */
  async function settleAll(f: FourthEffects, world: World, random: Random, log: string[]) {
    for (let left = DRAIN_TURNS; left > 0; left -= 1) {
      const open = await Promise.all(world.rounds.map((round) => recoveriesOf(f, round)))
      if (world.rounds.every((round) => round.applied) && open.every((each) => !each.length)) {
        break
      }
      await turn(f, world, random, log, true)
    }
  }

  /** Once events stop, each round settles and every record still there has its true file. */
  async function drain(f: FourthEffects, world: World, random: Random, log: string[]) {
    world.focus = null
    world.stuck = null
    await f.fixture.fake.fault('')
    log.push('drain')
    await settleAll(f, world, random, log)
    for (const { runId } of world.rounds) {
      log.push(`answers: ${JSON.stringify(await answerUnknowns(f, runId))}`)
    }
    if (world.rounds.length === 1) {
      assert.isTrue(await approveSecond(f, world), 'a settled round frees its source')
      await settleAll(f, world, random, log)
    }
    for (const round of world.rounds) {
      assert.deepEqual(await round.send(), { ended: 'sent' })
      await invariants(f, world)
      const standing = new Set((await f.fixture.fake.items()).map((item) => item.pk))
      const files = await round.files()
      const latest = latestFiles(files)
      assert.isTrue(
        latest.every((file) => file.recordModel === 'stockitem' || file.state.reason === null),
      )
      const file = latest.find(({ recordModel }) => recordModel === 'stockitem')
      const states = await f.states(round.runId)
      const create = states.find((state) => state.operationKey === f.capture[round.lot].id)!
      if (isWritten(create) && standing.has(create.remotePks[0]!)) {
        assert.isNull(file?.state.reason, 'a record still there has its file')
        await assertTrue(f, round, world, file!, files)
      }
      const sent = (await uploads(f)).length
      await round.send()
      assert.lengthOf(await uploads(f), sent, 'nothing more is due')
    }
  }

  async function sequence(seed: number) {
    const random = generator(seed)
    const log: string[] = []
    const f = await fifthEffectsFixture()
    try {
      const photo = await f.seedVersion('image/png', PART_ATTACHMENT_PNG)
      // A file on the Part too, so the round has two records to tell of.
      const { plan } = await partEffect(f, 5, 'part_attachment')
      const first = await reserveWithFiles(f, {
        ...plan,
        operations: [f.stock('a', { details: STOCK_DETAILS, tags: TAGS })],
        evidence: [...plan.evidence!, photo],
        attachments: [f.attachment('a', photo)],
      })
      const world: World = {
        rounds: [{ ...first, lot: 'a', applied: false, tried: false }],
        sending: null,
        focus: FOCUSES[(seed - 1) % FOCUSES.length]!,
        noteFault: NOTE_FAULTS[(seed - 1) % NOTE_FAULTS.length]!,
        journal: '',
        kept: new Map(),
        edits: 0,
        stuck: null,
        stopping: false,
        reached: new Set(),
      }
      for (let index = 0; index < TURNS; index += 1) {
        await turn(f, world, random, log)
        if (await nothingLeft(f, world)) {
          if (world.rounds.length > 1) {
            break
          }
          await approveSecond(f, world)
        }
        // A fault mostly passes, so that a sequence gets somewhere.
        if (random.chance(0.7)) {
          await f.fixture.fake.fault('')
        }
      }
      await drain(f, world, random, log)
      if (process.env.FILE_SEQUENCE_TRACE) {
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
    'seeded sequences attach each record’s true file once and never touch the effects',
    { timeout: 900000 },
    async () => {
      const reached = new Set<string>()
      for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
        for (const outcome of await sequence(seed)) {
          reached.add(outcome)
        }
      }
      if (FIRST_SEED === 1 && SEEDS >= DEFAULT_SEEDS) {
        assert.deepEqual([...reached].sort(), REACHED, 'the default seeds reach every outcome')
      }
    },
  )
})
