import { useSystemClock } from '#test/support/clocks.ts'
import { assert, chai, describe, test } from 'vitest'
import { lotStockSelections } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { cancelRun } from '#/execution/authority.service.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { linkEffectKey, tagsEffectKey } from '#/execution/effects/stock-steps.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { STOCK_DETAILS } from '#test/support/created-part.ts'
import { fifthEffectsFixture, keyHash, type FourthEffects } from '#test/support/fourth-effects.ts'
import { assertModelled, assertRefusalsSettled } from '#test/support/part-effects.ts'
import { PART_ATTACHMENT_PNG } from '#test/support/part-attachment.ts'
import { pick, seededRandom } from '#test/support/seeded-sequence.ts'
import { answerUnknowns } from '#test/support/create-answers.ts'

useSystemClock()

/**
 * Seeded `/5` runs of one stock line: its create with details, link, tags and photo. Events land
 * before the run, between attempts, and between any two calls an attempt makes.
 */
describe('fifth-effects-sequence', () => {
  // Twelve seeds from here reach every kind of outcome.
  const FIXED_SEED = 339
  const SEEDS = Number(process.env.FIFTH_SEQUENCE_SEEDS ?? 12)
  // A wide search runs as several processes, each from its own first seed.
  const FIRST_SEED = Number(process.env.FIFTH_SEQUENCE_FIRST_SEED ?? FIXED_SEED)
  const ATTEMPTS = 8
  const DRAIN_ROUNDS = 14

  const TAGS = ['NOS', 'shelf 3']
  const FAULTS = [
    '',
    'stock_tags_lost',
    'stock_tags_lost',
    'stock_tags_deferred',
    'stock_tags_deferred',
    'stock_tags_deferred',
    'stock_tags_partial',
    'read_unavailable',
    'read_unavailable',
    'link_lost',
    'link_deferred',
    'attachment_drop',
    // The create is stored and its reply names the item alone, so its details are unproven.
    'malformed',
    'malformed',
  ] as const
  /** The fake's 501 for a photo whose item went after its last read: nobody recorded it. */
  const UNRECORDED = ['attachment_item_missing']
  /** What a deleted item leaves the run with (`assertDeletion`). */
  const DELETED_OUTCOMES = ['confirmed', 'create settled', 'own_record_missing', 'ruled out']
  /**
   * When someone deletes the item, by seed: at random, straight before or after an update is sent,
   * once the tags are confirmed, or after the create's reply was misread. `refused update` deletes
   * it at random too, and InvenTree mostly refuses its updates.
   */
  const DELETIONS = [
    'random',
    'before update',
    'refused update',
    'confirmed',
    'after update',
    'random',
    'unread create',
  ] as const
  /** Every other seed loses each tags update until a late one lands, so seeds reach a resend. */
  const restingFault = (seed: number) => (seed % 2 ? 'stock_tags_deferred' : '')
  /**
   * Someone else's tags, the last of them the plan's own. Each has two, since a partial read
   * leaves one out and InvenTree never reads a tagged item as untagged.
   */
  const FOREIGN = [['theirs', 'spares'], ['theirs', 'NOS'], TAGS]

  type Event =
    | { kind: 'fault'; value: string }
    | { kind: 'tag_item'; tags: string[] }
    | {
        kind:
          | 'commit_late_tags'
          | 'drop_late_tags'
          | 'commit_late_link'
          | 'drop_late_link'
          | 'take_stock'
          | 'delete_stock'
          | 'review_edit'
          | 'cancel'
          | 'stop'
          | 'crash'
      }

  class Crash extends Error {}

  /** What happened outside the journal, and the attempt's stop signal. */
  interface World {
    /** How many requests the fake had answered when someone else last tagged the item. */
    taggedAt: number | null
    partialReads: boolean
    deleted: boolean
    /** Someone changed the item's quantity, so a check of its create can never match again. */
    taken: boolean
    edits: number
    /** How the tags step ended, which no later step may change. */
    ended: string | null
    reached: Set<string>
    stopping: boolean
    /** The fault left in place between attempts. */
    resting: string
    deletion: (typeof DELETIONS)[number]
  }

  type Capture = FourthEffects['capture']

  /** An event at one checkpoint of an attempt, which passes some 40 of them. */
  function checkpointEvent(next: () => number, phase: string): Event | null {
    // Only a stop between an intent's commit and its health check proves the request unsent.
    if (phase === 'intent_committed' && next() < 0.04) {
      return { kind: 'stop' }
    }
    return next() < 0.88 ? null : anyEvent(next)
  }

  /** The seed's own event at this checkpoint: the item's deletion, its lead-up or a refusal. */
  async function plannedEvent(
    f: FourthEffects,
    runId: string,
    world: World,
    next: () => number,
    phase: string,
    intentId: string | undefined,
  ): Promise<Event | null> {
    const at = phase === 'intent_committed' ? 'before' : phase === 'response_received' && 'after'
    if (!at || world.deleted) {
      return null
    }
    const states = await f.states(runId)
    if (world.deletion === 'refused update') {
      // Unknown once an update's intent commits, so this refuses resends too.
      const updating = states.some(
        ({ kind, certainty }) => kind === 'stock_tags' && certainty === 'unknown',
      )
      const refused = updating && at === 'before' && next() < 0.7
      return refused ? { kind: 'fault', value: 'reject_stock_tags' } : null
    }
    const sending = states.find((state) => state.createIntentId === intentId)
    if (world.deletion === 'unread create') {
      const creating = sending?.kind === 'create_stock' && at === 'before'
      return creating ? { kind: 'fault', value: 'malformed' } : null
    }
    const updating = sending?.kind === 'stock_tags' && world.deletion === `${at} update`
    return updating ? { kind: 'delete_stock' } : null
  }

  function anyEvent(next: () => number): Event {
    const roll = next()
    if (roll < 0.5) {
      return { kind: 'fault', value: pick(next, FAULTS) }
    }
    const kinds = [
      'commit_late_tags',
      'commit_late_tags',
      'drop_late_tags',
      'commit_late_link',
      'drop_late_link',
      'take_stock',
      'review_edit',
      'review_edit',
    ] as const
    if (roll < 0.82) {
      return { kind: pick(next, kinds) }
    }
    if (roll < 0.87) {
      return { kind: 'tag_item', tags: pick(next, FOREIGN) }
    }
    return {
      kind: pick(next, ['delete_stock', 'cancel', 'stop', 'stop', 'crash', 'crash', 'crash']),
    }
  }

  /** The operator edits the approved lot's details in Review: the approved plan stays as it was. */
  async function reviewEdit(capture: Capture, edits: number) {
    const { batch: held } = lotStockSelections(capture.batch.stock, capture.a.id)
    await capture.edit({
      kind: 'lot',
      id: capture.a.id,
      stock: { batch: { mode: 'set', value: `edited ${edits}` }, base: { batch: held } },
    })
  }

  async function land(f: FourthEffects, runId: string, step: Event, world: World) {
    const { fake } = f.fixture
    const [item] = await fake.items()
    switch (step.kind) {
      case 'fault':
        world.partialReads ||= step.value === 'stock_tags_partial'
        return void (await fake.fault(step.value))
      case 'commit_late_tags':
        return void (await fake.commitDeferredTags())
      case 'drop_late_tags':
        return void (await fake.dropDeferredTags())
      case 'commit_late_link':
        return void (await fake.commitDeferredLinks())
      case 'drop_late_link':
        return void (await fake.dropDeferredLinks())
      case 'review_edit':
        world.edits += 1
        return reviewEdit(f.capture, world.edits)
      case 'tag_item':
        if (item && (await fake.tagItem(item.pk, step.tags))) {
          world.taggedAt = (await fake.records()).length
        }
        return
      case 'take_stock':
        world.taken ||= Boolean(item)
        return item && fake.takeFromItem(item.pk)
      case 'delete_stock':
        world.deleted ||= Boolean(item)
        return item && fake.deleteItem(item.pk)
      case 'cancel':
        return void (await transaction(f.fixture.db.pool, (client) =>
          cancelRun(client, runId, f.fixture.identity.actor),
        ).catch(() => undefined))
      case 'stop':
        world.stopping = true
        return
      case 'crash':
        throw new Crash('crash')
    }
  }

  const sorted = (tags: string[]) => [...tags].sort()
  const bodyOf = (record: { body: Buffer }) => JSON.parse(record.body.toString('utf8')) as object

  /**
   * After every step:
   * - the line is created at most once, with exactly the approved details, whatever Review holds now;
   * - each tags update sends exactly the approved tags, to the confirmed item, only after a scan or
   *   read answered since the link was sent, and only straight after a read of the item with tags;
   * - no update is sent once a read could have shown someone else's tags. InvenTree has no
   *   conditional update, so tags set between that read and the update may be replaced;
   * - without anyone else tagging it, the item holds no tags or the approved ones, and a step
   *   shown as unwritten, with no conflict, has left none there;
   * - a tags step is confirmed only by a read-back of its own, and its conflict has a cause;
   * - a deleted item has one outcome, whichever read finds it: an update that may have been sent
   *   settles as `own_record_missing`, one never sent is ruled out with no conflict and no offer, and
   *   confirmed tags stay confirmed and say their item went. None of these changes later;
   * - a write InvenTree refused is over (`assertRefusalsSettled`);
   * - a run holds at most one unknown effect, which leaves it requiring recovery.
   */
  async function invariants(f: FourthEffects, runId: string, world: World) {
    const records = await f.fixture.fake.records()
    const creates = records.filter((sent) => sent.method === 'POST' && sent.path === '/api/stock/')
    assert.ok(creates.length <= 1, 'the line is created at most once')
    for (const create of creates) {
      assert.deepEqual(bodyOf(create), {
        part: '144',
        location: '43',
        quantity: '17',
        ...STOCK_DETAILS,
        status: 50,
      })
    }
    const states = await f.states(runId)
    for (const kind of await assertRefusalsSettled(f, runId, states)) {
      world.reached.add(`refused ${kind}`)
    }
    const state = (key: string) => states.find((item) => item.operationKey === key)!
    const stock = state(f.capture.a.id)
    const link = state(linkEffectKey(f.capture.a.id))
    const tags = state(tagsEffectKey(f.capture.a.id))
    const path = `/api/stock/${stock.remotePks[0]}/?tags=true`

    records.forEach((sent, index) => {
      if (sent.method !== 'PATCH') {
        return
      }
      assert.strictEqual(sent.path, path, 'tags go to the line’s own item')
      assert.deepEqual(bodyOf(sent), { tags: TAGS })
      const linked = records.findIndex((record) => record.path === '/api/barcode/link/')
      const scanned = records.findIndex(
        (record, at) => at > linked && record.path === '/api/barcode/',
      )
      assert.ok(linked >= 0 && scanned > linked && scanned < index, 'tags follow a proven link')
      const before = records[index - 1]!
      assert.deepEqual([before.method, before.path], ['GET', path], 'a read precedes each update')
      const readSinceTagged = records
        .slice(world.taggedAt ?? index, index)
        .some((record) => record.method === 'GET' && record.path === path)
      assert.ok(!readSinceTagged, 'no update follows a read that showed someone else’s tags')
    })

    const [item] = await f.fixture.fake.items()
    const stored = item ? sorted(await f.fixture.fake.itemTags(item.pk)) : null
    if (stored?.length && world.taggedAt === null) {
      assert.deepEqual(stored, sorted(TAGS))
      const claimed = tags.certainty !== 'none' || tags.conflict !== null
      assert.ok(claimed, 'tags this run set are never shown as unwritten')
    }
    if (tags.certainty === 'confirmed') {
      assert.deepEqual([stock.certainty, link.certainty], ['confirmed', 'confirmed'])
      assert.ok(await matchedReadBacks(f, runId, tags.operationKey), 'its own read confirmed it')
      if (stored && world.taggedAt === null) {
        assert.deepEqual(stored, sorted(TAGS))
      }
    }
    if (tags.conflict === 'tags_conflict') {
      assert.ok(world.taggedAt !== null || world.partialReads, 'other tags were read')
    }
    assertDeletion(states, stock, tags, world)
    const unknowns = states.filter((item) => item.certainty === 'unknown')
    assert.ok(unknowns.length <= 1, 'a run holds at most one unknown effect')
    if (unknowns.length) {
      assert.strictEqual((await f.snapshot(runId)).state, 'recovery_required')
    }
    const keyed = (await f.fixture.fake.items()).filter(
      (row) => row.barcode_hash === keyHash(f.stock('a').barcode),
    )
    assert.ok(keyed.length <= 1, 'one key names at most one item')
  }

  /** What the run says of the tags step once InvenTree has said its item is deleted. */
  function assertDeletion(
    states: SupportedState[],
    stock: SupportedState,
    tags: SupportedState,
    world: World,
  ) {
    const offers = offered(states, true).filter((choice) => choice.key === tags.operationKey)
    const settled = tags.conflict === 'own_record_missing'
    assert.ok(world.deleted || !stock.recordDeleted, 'the item was deleted')
    if (settled) {
      assert.ok(stock.recordDeleted && tags.createIntentId, 'an update may have been sent')
      assert.deepEqual(tags.remotePks, stock.remotePks)
    }
    if (tags.targetDeleted) {
      assert.ok(stock.recordDeleted && !tags.createIntentId, 'no update was sent')
    }
    if (settled || tags.targetDeleted) {
      assert.deepEqual([tags.certainty, offers], ['none', []])
    } else if (stock.recordDeleted) {
      assert.ok(tags.conflict || tags.certainty !== 'none', 'an unsent step is ruled out')
      assert.strictEqual(tags.parentDeleted, tags.certainty === 'confirmed')
    }
    if (stock.conflict) {
      assert.strictEqual(stock.conflict, 'own_record_missing')
      assert.ok(tags.targetDeleted, 'the line’s tags are ruled out with it')
      world.reached.add('create settled')
    }
    const now = tags.conflict ?? (tags.targetDeleted ? 'ruled out' : tags.certainty)
    const ends = tags.conflict !== null || tags.targetDeleted || tags.certainty === 'confirmed'
    assert.ok(world.ended === null || world.ended === now, `the tags step stays ${world.ended}`)
    world.ended = ends ? now : null
    if (stock.recordDeleted && ends) {
      world.reached.add(now)
    }
  }

  /** The step's read-backs of its own item that answered 200 and were assessed as a match. */
  async function matchedReadBacks(f: FourthEffects, runId: string, key: string) {
    const { rows } = await f.fixture.db.pool.query(
      `SELECT count(*)::int AS n FROM executor_supported_assessment a
       JOIN executor_supported_intent i ON i.id = a.intent_id
       JOIN executor_supported_result r ON r.intent_id = i.id
       WHERE a.run_id = $1 AND i.operation_key = $2 AND a.outcome = 'matches' AND r.status = 200
         AND convert_from(i.request_bytes, 'UTF8') LIKE '%"read_back"%'`,
      [runId, key],
    )
    return (rows[0] as { n: number }).n
  }

  /** The journal facts an applied recovery must add to: intents, receipts and conflicts. */
  async function journalFacts(f: FourthEffects, runId: string) {
    const { rows } = await f.fixture.db.pool.query(
      `SELECT (SELECT count(*) FROM executor_supported_intent WHERE run_id = $1)
          + (SELECT count(*) FROM executor_supported_assessment WHERE run_id = $1)
          + (SELECT count(*) FROM executor_supported_conflict WHERE run_id = $1) AS n`,
      [runId],
    )
    return Number((rows[0] as { n: string }).n)
  }

  function offered(states: SupportedState[], recoveryRequired: boolean) {
    return states.flatMap((state) => {
      const action = supportedEffectResultState(
        state,
        { inactive: true, recoveryRequired },
        states,
      ).recovery_action
      return action ? [{ key: state.operationKey, action, certainty: state.certainty }] : []
    })
  }

  const describeStates = (states: SupportedState[]) =>
    states
      .map((state) => `${state.kind}:${state.certainty}/${state.verification}/${state.conflict}`)
      .join(' ')

  /**
   * Once faults stop and late writes have landed or never will, offered recoveries settle it, with
   * the operator's answer for a create they can't.
   */
  async function drain(
    f: FourthEffects,
    runId: string,
    world: World,
    next: () => number,
    log: string[],
  ) {
    for (let round = 0; round < DRAIN_ROUNDS; round += 1) {
      const states = await f.states(runId)
      if ((await f.snapshot(runId)).state !== 'recovery_required') {
        return
      }
      const choices = offered(states, true).filter((choice) => choice.certainty !== 'confirmed')
      if (!choices.length) {
        break
      }
      const choice = pick(next, choices)
      log.push(`drain ${round}: select ${choice.action} ${choice.key.slice(0, 8)}`)
      const recoveryIds = [await f.recover(runId, choice.key, choice.action)]
      const before = await journalFacts(f, runId)
      await f.apply(runId, { recoveryIds })
      assert.notStrictEqual(
        await journalFacts(f, runId),
        before,
        'a chosen recovery does something',
      )
      await invariants(f, runId, world)
      log.push(`  -> ${(await f.snapshot(runId)).state} ${describeStates(await f.states(runId))}`)
    }
    log.push(`answers: ${JSON.stringify(await answerUnknowns(f, runId))}`)
    await invariants(f, runId, world)
    assert.notStrictEqual(
      (await f.snapshot(runId)).state,
      'recovery_required',
      'recoveries and answers settle the run',
    )
  }

  /** Chooses an offered recovery, or ends the run's attempts when there is none. */
  async function choose(
    f: FourthEffects,
    runId: string,
    world: World,
    next: () => number,
    log: string[],
  ) {
    const states = await f.states(runId)
    const { state } = await f.snapshot(runId)
    const choices = offered(states, state === 'recovery_required')
    if (!choices.length) {
      log.push(`nothing offered (${state})`)
      assert.ok(
        !states.some((item) => item.certainty === 'unknown' && item.remotePks.length === 1),
        'an unknown effect whose record is known offers one',
      )
      return null
    }
    const unsettled = choices.filter((choice) => choice.certainty !== 'confirmed')
    // Checking confirmed steps again changes little, so a settled run mostly ends here.
    const unseen = world.deleted && !states.some((state) => state.recordDeleted)
    if (!unsettled.length && !unseen && next() < 0.7) {
      return null
    }
    // The tags step is chosen first most of the time: its recoveries are what this test is about.
    const tags = unsettled.filter((choice) => choice.key === tagsEffectKey(f.capture.a.id))
    const roll = next()
    const choice = pick(
      next,
      tags.length && roll < 0.7 ? tags : unsettled.length && roll < 0.95 ? unsettled : choices,
    )
    log.push(`select ${choice.action} ${choice.key.slice(0, 8)}`)
    return [await f.recover(runId, choice.key, choice.action)]
  }

  async function attempt(
    f: FourthEffects,
    runId: string,
    recoveryIds: string[],
    world: World,
    next: () => number,
    log: string[],
  ) {
    const logged = async (step: Event, at: string) => {
      const detail = 'value' in step ? `=${step.value}` : 'tags' in step ? `=${step.tags}` : ''
      log.push(`  ${at}: ${step.kind}${detail}`)
      await land(f, runId, step, world)
    }
    try {
      if (next() < 0.6) {
        await logged(anyEvent(next), 'idle')
      }
      if (world.deletion === 'unread create' && recoveryIds.length > 0 && next() < 0.5) {
        await logged({ kind: 'delete_stock' }, 'idle')
      }
      world.stopping = false
      await f.apply(runId, {
        recoveryIds,
        stopped: () => world.stopping,
        checkpoint: async (phase, kind, intentId) => {
          const planned = await plannedEvent(f, runId, world, next, phase, intentId)
          const step = planned ?? checkpointEvent(next, phase)
          if (step) {
            await logged(step, `${phase}/${kind}`)
          }
        },
      })
    } catch (error) {
      if (error instanceof chai.AssertionError) {
        throw error
      }
      log.push(`  stopped ${(error as Error).message}`)
    }
    await f.fixture.fake.fault(world.resting)
    await invariants(f, runId, world)
    log.push(`  -> ${(await f.snapshot(runId)).state} ${describeStates(await f.states(runId))}`)
  }

  async function sequence(seed: number) {
    const next = seededRandom(seed)
    const log: string[] = []
    const f = await fifthEffectsFixture()
    try {
      const photo = await f.seedVersion('image/png', PART_ATTACHMENT_PNG)
      const { runId } = await f.reserve({
        operations: [f.stock('a', { details: STOCK_DETAILS, tags: TAGS })],
        evidence: [photo],
        attachments: [f.attachment('a', photo)],
      })
      const world: World = {
        taggedAt: null,
        partialReads: false,
        deleted: false,
        taken: false,
        edits: 0,
        ended: null,
        reached: new Set(),
        stopping: false,
        resting: restingFault(seed),
        deletion: DELETIONS[seed % DELETIONS.length]!,
      }
      await f.fixture.fake.fault(world.resting)
      let recoveryIds: string[] | null = []
      for (let index = 0; index < ATTEMPTS && recoveryIds; index += 1) {
        await attempt(f, runId, recoveryIds, world, next, log)
        if (world.deletion === 'confirmed' && world.ended === 'confirmed' && !world.deleted) {
          log.push('  delete_stock')
          await land(f, runId, { kind: 'delete_stock' }, world)
        }
        recoveryIds = index + 1 < ATTEMPTS ? await choose(f, runId, world, next, log) : null
      }
      await f.fixture.fake.fault('')
      await land(f, runId, { kind: next() < 0.5 ? 'commit_late_tags' : 'drop_late_tags' }, world)
      await land(f, runId, { kind: next() < 0.5 ? 'commit_late_link' : 'drop_late_link' }, world)
      await invariants(f, runId, world)
      await drain(f, runId, world, next, log)
      await assertModelled(f, runId, UNRECORDED)
      const tags = (await f.states(runId)).find((item) => item.kind === 'stock_tags')!
      const updates = (await f.requests('PATCH')).length
      const reached = [...world.reached].sort()
      const outcome = { certainty: tags.certainty, conflict: tags.conflict, updates, reached }
      if (process.env.FIFTH_SEQUENCE_TRACE) {
        console.log(`seed ${seed}: ${JSON.stringify(outcome)}\n${log.join('\n')}`)
      }
      return outcome
    } catch (error) {
      assert.fail(`seed ${seed}: ${log.join('\n')}\n${(error as Error).stack}`)
    } finally {
      await f.dispose()
    }
  }

  test(
    'seeded /5 sequences create one item, never write over other tags, and always settle',
    { timeout: 900000 },
    async () => {
      const outcomes: Awaited<ReturnType<typeof sequence>>[] = []
      for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
        outcomes.push(await sequence(seed))
      }
      // The fixed seeds must reach what they are for: a resend, a confirmation, a conflict and a refusal.
      if (FIRST_SEED === FIXED_SEED && SEEDS >= 12) {
        assert.ok(
          outcomes.some((outcome) => outcome.updates > 1 && outcome.certainty === 'confirmed'),
        )
        assert.ok(
          outcomes.some((outcome) => outcome.updates > 0 && outcome.conflict === 'tags_conflict'),
        )
        assert.ok(
          outcomes.some((outcome) => outcome.updates === 0 && outcome.conflict === 'tags_conflict'),
        )
        assert.ok(outcomes.some(({ reached }) => reached.includes('refused stock_tags')))
        assert.deepEqual(
          DELETED_OUTCOMES.filter((each) => outcomes.some(({ reached }) => reached.includes(each))),
          DELETED_OUTCOMES,
          'the default seeds reach every outcome of a deleted item',
        )
      }
    },
  )
})
