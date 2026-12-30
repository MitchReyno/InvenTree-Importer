import { assert, chai, describe, test } from 'vitest'
import { cleanupScope, type TestCleanup } from '@invimport/test-kit'
import { transaction } from '#/db/database.ts'
import { sha256 } from '#/digest.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { generator } from '#test/support/continuation.ts'
import { storedArchive } from '#test/support/evidence-archives.ts'
import { orderEffectsFixture } from '#test/support/order-effects.ts'
import { reserveWithFiles } from '#test/support/record-files-sent.ts'
import { roundFiles } from './due-files.service.ts'
import { archiveName, buildArchive, decodeEvidenceArchive } from './evidence-archive.ts'

useSystemClock()

/**
 * Three rounds of one order, with the same evidence or not, whose files go wrong between any two
 * requests. The order's provenance files and archives never stand in for each other, and no round
 * changes what an earlier one says of its archive.
 */
describe('record-files-archive-sequence', () => {
  type Random = ReturnType<typeof generator>
  type Round = Awaited<ReturnType<typeof reserveWithFiles>> & { zipName: string }

  const EVENTS = [
    'attachment_drop_purchaseorder',
    'attachment_refused_purchaseorder',
    'attachment_refused_kept_purchaseorder',
    'attachment_large_404',
    'read_unavailable',
    'unreadable',
    'stop',
    'crash',
    '',
  ] as const
  /** How the first archive's upload goes wrong; each seed takes the next. */
  const FOCUSES = EVENTS
  const REACHED = [
    'attached',
    'found, not sent',
    'held already',
    'not built',
    'not_known',
    'not_sent',
    'refused',
    'second archive',
  ]
  const DEFAULT_SEEDS = 9
  const SEEDS = Number(process.env.ARCHIVE_SEQUENCE_SEEDS ?? DEFAULT_SEEDS)
  const FIRST_SEED = Number(process.env.ARCHIVE_SEQUENCE_FIRST_SEED ?? 1)
  const TURNS = 6

  async function sequence(t: TestCleanup, seed: number) {
    const random: Random = generator(seed)
    const log: string[] = []
    const reached = new Set<string>()
    const f = await orderEffectsFixture(t)
    const { fake, store } = f.fixture
    const read = store!.read.bind(store)
    let readable = true
    store!.read = (digest) =>
      readable ? read(digest) : Promise.reject(new Error('blob_unreadable'))

    const photo = Buffer.from(`photo ${seed}`)
    const few = await storedArchive(f.base, { 'bag.jpg': photo })
    const more = await storedArchive(f.base, {
      'bag.jpg': photo,
      'invoice.pdf': Buffer.from('invoice'),
    })
    // A document comes before the last round, or before the second and may be gone by the last.
    const lists = [
      [few, few, more],
      [few, more, few],
      [few, more, more],
    ][seed % 3]!
    await f.capture.edit({
      kind: 'add_lot',
      label: 'Packet C',
      note: '3 counted.',
      part_subject_id: f.capture.partId,
    })
    const third = f.capture.batch.lots.find(({ label }) => label === 'Packet C')!
    /** Each round's lot; the third takes the first's place in the order. */
    const LOTS = [
      { lot: 'a', stock: {} },
      { lot: 'b', stock: {} },
      {
        lot: 'a',
        stock: {
          operationKey: third.id,
          contributionKey: third.contribution_key,
          barcode: contributionBarcode(f.source.original_key, third.contribution_key),
        },
      },
    ] as const
    const built = await Promise.all(
      lists.map((list) =>
        buildArchive(decodeEvidenceArchive(list.bytes, list.digest.toString('hex')), read),
      ),
    )
    const names = built.map((bytes) => archiveName(sha256(bytes)))
    const rounds: Round[] = []

    async function nextRound() {
      const [first] = rounds
      const { lot, stock } = LOTS[rounds.length]!
      const earlier = first
        ? { prior: await f.run(first.runId).prior(), status: 'placed' as const }
        : {}
      const run = await reserveWithFiles(
        f.base,
        {
          operations: [f.stock(lot, stock)],
          purchaseOrder: f.order({ ...earlier, lots: { [lot]: { stock } } }),
        },
        {},
        lists[rounds.length],
      )
      assert.strictEqual((await f.apply(run.runId)).state, 'settled_complete')
      rounds.push({ ...run, zipName: names[rounds.length]! })
      log.push(`round ${rounds.length - 1}`)
    }

    const archiveOf = async (round: Round) =>
      (await round.files()).find(({ purpose }) => purpose === 'archive')

    /** Zips a round has confirmed on the order. */
    const confirmed = new Set<string>()

    /** Every round with a zip the order has says so, whichever round sent it, and none after that owes it. */
    async function pages() {
      const { pool } = f.fixture.db
      for (const round of rounds) {
        if ((await archiveOf(round))?.state.reason === null) {
          confirmed.add(round.zipName)
        }
      }
      for (const round of rounds) {
        const states = await f.states(round.runId)
        const { files, archiveHeldAlready } = await transaction(pool, (client) =>
          roundFiles(client, round.runId, round.plan, states),
        )
        const own = files.find(({ purpose }) => purpose === 'archive')
        assert.strictEqual(
          archiveHeldAlready || own?.reason === null,
          confirmed.has(round.zipName),
          `round ${rounds.indexOf(round)} says whether the order has its zip`,
        )
      }
    }

    /** What the order holds, by name. */
    async function onOrder() {
      const { rows } = await f.fixture.db.pool.query<{ filename: string; bytes: Buffer }>(
        `SELECT filename, bytes FROM fake_part_attachment WHERE model_type='purchaseorder'`,
      )
      return rows
    }

    async function invariants() {
      const held = await onOrder()
      const digests = held.map(({ bytes }) => sha256(bytes).toString('hex'))
      assert.lengthOf(new Set(digests), digests.length, 'the order holds no file twice')
      for (const { filename, bytes } of held.filter(({ filename }) => filename.endsWith('.zip'))) {
        assert.isTrue(
          built.some((zip) => zip.equals(bytes)),
          `${filename} is a list's zip`,
        )
      }
      for (const round of rounds) {
        for (const file of await round.files()) {
          if (file.recordModel === 'purchaseorder' && file.state.reason === null) {
            assert.include(digests, file.fileDigest.toString('hex'), 'attached is really there')
          }
        }
        reached.add((await archiveOf(round))?.state.reason ?? 'attached')
      }
      await pages()
      const requests = await fake.records()
      let looked = false
      for (const { method, path, body } of requests) {
        if (method === 'GET' && path.startsWith('/api/attachment/?')) {
          looked = true
        } else if (method === 'POST' && path === '/api/attachment/') {
          const zip = names.some((name) => body.includes(`filename="${name}"`))
          assert.isTrue(looked || !zip, 'a zip is looked for before each send')
          looked = false
        }
      }
    }

    let focus: (typeof EVENTS)[number] | null = FOCUSES[(seed - 1) % FOCUSES.length]!

    async function send(round: Round, events: boolean) {
      let stopping = false
      const land = async (event: (typeof EVENTS)[number]) => {
        log.push(`  ${event || 'clear'}`)
        if (event === 'crash') {
          throw new Error('crash')
        }
        if (event === 'stop') {
          stopping = true
        } else if (event === 'unreadable') {
          readable = false
        } else {
          await fake.fault(event)
        }
      }
      const checkpoint = async (phase: string, kind: string) => {
        if (!events) {
          return
        }
        const sending = phase === 'intent_committed' && kind === 'upload'
        if (sending && focus !== null && (await archiveOf(round))?.lastTried) {
          const event = focus
          focus = null
          return land(event)
        }
        if (random.chance(0.12)) {
          await land(random.pick(EVENTS)!)
        }
      }
      log.push(`send ${rounds.indexOf(round)}`)
      if (events && focus === 'unreadable') {
        focus = null
        await land('unreadable')
      }
      const uploads = async () =>
        (await f.requests('POST', '/api/attachment/')).filter(({ body }) =>
          body.includes(`filename="${round.zipName}"`),
        ).length
      const before = await uploads()
      const was = await archiveOf(round)
      try {
        const { ended } = await round.send({ checkpoint, stopped: () => stopping })
        log.push(`  -> ${ended}`)
        const now = await archiveOf(round)
        if (!now && !readable) {
          reached.add('not built')
        } else if (!now && ended === 'sent') {
          reached.add('held already')
          assert.strictEqual(await uploads(), before)
        } else if (now?.state.reason === null && was?.state.reason !== null) {
          reached.add((await uploads()) === before ? 'found, not sent' : 'attached')
        }
      } catch (error) {
        if (error instanceof chai.AssertionError) {
          throw error
        }
        log.push(`  stopped: ${(error as Error).message}`)
      }
      await invariants()
    }

    try {
      await nextRound()
      for (let turn = 0; turn < TURNS; turn += 1) {
        await send(random.pick(rounds)!, true)
        if (random.chance(0.6)) {
          await fake.fault('')
          readable = true
        }
        if (rounds.length < LOTS.length && random.chance(0.4)) {
          await fake.fault('')
          await nextRound()
        }
      }
      log.push('drain')
      await fake.fault('')
      readable = true
      while (rounds.length < LOTS.length) {
        await nextRound()
      }
      for (const round of rounds) {
        await send(round, false)
        const own = (await round.files()).filter(({ purpose, recordModel }) => {
          return purpose === 'provenance' && recordModel === 'purchaseorder'
        })
        assert.isTrue(own.every(({ state }) => state.reason === null))
      }
      assert.sameMembers(
        [...confirmed],
        [...new Set(names)],
        'every round says the order has its zip',
      )
      const zips = (await onOrder()).filter(({ filename }) => filename.endsWith('.zip'))
      assert.sameMembers(
        zips.map(({ filename }) => filename),
        [...new Set(names)],
      )
      if (zips.length > 1) {
        reached.add('second archive')
      }
      if (process.env.ARCHIVE_SEQUENCE_TRACE) {
        console.log(`seed ${seed} reached ${[...reached].sort().join()}:\n${log.join('\n')}`)
      }
      return reached
    } catch (error) {
      assert.fail(`seed ${seed}: ${log.join('\n')}\n${(error as Error).stack}`)
    }
  }

  test(
    'seeded sequences leave the order one zip for each list, whatever goes wrong',
    { timeout: 900000 },
    async () => {
      const reached = new Set<string>()
      for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
        for (const outcome of await cleanupScope((t) => sequence(t, seed))) {
          reached.add(outcome)
        }
      }
      if (FIRST_SEED === 1 && SEEDS >= DEFAULT_SEEDS) {
        assert.deepEqual([...reached].sort(), REACHED, 'the default seeds reach every outcome')
      }
    },
  )
})
