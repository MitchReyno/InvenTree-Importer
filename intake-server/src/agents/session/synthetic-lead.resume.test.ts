import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { syntheticLeadTurn } from '#/agents/session/synthetic-lead.ts'
import {
  OVERLONG_MARKING,
  REFERENCE,
  leadBatch,
  leadInput,
  leadTurn,
  pinnedId,
  type BatchOptions,
  type BatchSnapshot,
  type Call,
  type LeadBatch,
  type Photo,
  type Reply,
} from '#test/support/synthetic-lead-batch.ts'

useSystemClock()

describe('synthetic-lead.resume', () => {
  type Checkpoint = Record<string, unknown>

  async function withCwd<T>(run: (cwd: string) => Promise<T>) {
    const cwd = await mkdtemp(join(tmpdir(), 'synthetic-lead-resume-'))
    try {
      return await run(cwd)
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  }

  const checkpointPath = (cwd: string) => join(cwd, 'synthetic-lead.json')

  async function savedCheckpoint(cwd: string): Promise<Checkpoint | undefined> {
    try {
      return JSON.parse(await readFile(checkpointPath(cwd), 'utf8')) as Checkpoint
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined
      }
      throw error
    }
  }

  /**
   * Runs `run` with `around` told of each save onto the checkpoint, numbered from 0: the lead
   * writes beside and renames over, so each rename is one durable state. Whatever either hook
   * throws reaches the lead as a failed save.
   */
  async function aroundSaves<T>(
    around: {
      before?: (save: number) => void
      after?: (save: number, path: string) => Promise<void>
    },
    run: () => Promise<T>,
  ) {
    const fsPromises = createRequire(import.meta.url)('node:fs/promises') as {
      rename: (from: string, to: string) => Promise<void>
    }
    const rename = fsPromises.rename
    let saves = 0
    fsPromises.rename = async (from, to) => {
      if (!to.endsWith('synthetic-lead.json')) {
        return rename(from, to)
      }
      const save = saves
      saves += 1
      around.before?.(save)
      await rename(from, to)
      await around.after?.(save, to)
    }
    syncBuiltinESMExports()
    try {
      return await run()
    } finally {
      fsPromises.rename = rename
      syncBuiltinESMExports()
    }
  }

  interface DurableCheckpoint {
    observations?: Record<string, { id: string; lotId?: string; published?: boolean } | null>
    identityPublished?: string[]
    proposalLots?: Record<string, string>
    estimateSent?: Record<string, { key: string }>
  }

  /**
   * The rule every save onto the checkpoint keeps, whatever stops the turn that writes it, given
   * the file it replaces: under `/7`, a newly stated identity key lands with its cited readings
   * settled in that lot and its proposal owned (`identityPublished`). Which fields each save
   * changes together is pinned per scenario (`timing`), so a change split over two saves fails too.
   */
  function durableRules(
    before: DurableCheckpoint | undefined,
    saved: DurableCheckpoint,
    mode: 6 | 7,
  ) {
    const keys = saved.identityPublished ?? []
    if (mode === 7) {
      const observations = Object.values(saved.observations ?? {})
      const stated = before?.identityPublished ?? []
      for (const key of keys.filter((each) => !stated.includes(each))) {
        const [lot, , cited] = key.split('@')
        for (const id of cited.split(',')) {
          const observation = observations.find((each) => each?.id === id)
          assert.strictEqual(observation?.lotId, lot, `cited ${id} is placed in ${lot}`)
          assert.strictEqual(
            observation?.published,
            true,
            `cited ${id} is settled with its identity`,
          )
        }
        const owned = Object.values(saved.proposalLots ?? {}).includes(lot)
        assert.ok(owned, `the identity of ${lot} is owned`)
      }
    }
  }

  /**
   * Fails unless the checkpoint a completed scenario leaves is settled: nothing pending, every
   * reading placed and settled with its identity, and each lot holding one with its identity stated
   * and, unless `owned` is false, its proposal owned. Only `/7` reads ownership; a `/6` checkpoint
   * from before it was recorded has none for an identity the lead does not state again.
   */
  function assertSettled(saved: Checkpoint, at: string, owned = true) {
    assert.deepEqual(saved.pending, [], `${at}: nothing pending`)
    const placed = Object.values(saved.observations as Record<string, Reply | null>).filter(
      (observation) => observation !== null,
    )
    assert.ok(placed.length, `${at}: readings recorded`)
    for (const observation of placed) {
      assert.strictEqual(
        typeof observation.lotId,
        'string',
        `${at}: ${String(observation.id)} placed`,
      )
      assert.strictEqual(observation.published, true, `${at}: ${String(observation.id)} settled`)
    }
    for (const lot of new Set(placed.map((observation) => String(observation.lotId)))) {
      const keys = saved.identityPublished as string[]
      assert.ok(
        keys.some((key) => key.startsWith(`${lot}@`)),
        `${at}: ${lot} has its identity`,
      )
      if (owned) {
        const owner = Object.values(saved.proposalLots as Record<string, string>).includes(lot)
        assert.ok(owner, `${at}: ${lot}'s identity is owned`)
      }
    }
  }

  class Crash extends Error {}

  /**
   * Where a run dies: at the `index`th tool call (`before` it reaches the server, or `after`, its
   * reply lost) or the `index`th save onto the checkpoint (`before` the file is renamed into place,
   * or just `after`). Calls and saves are numbered across the whole scenario.
   */
  interface Stop {
    at: 'call' | 'save'
    index: number
    when: 'before' | 'after'
  }

  /** Review's actions between turns. */
  type Review = (batch: LeadBatch) => void

  /** Replaces the checkpoint on disk with what `rewrite` makes of it, as another release left it. */
  interface Rewrite {
    rewrite: (saved: Checkpoint) => Checkpoint
  }

  /** A run of lead turns over one batch, with Review acting between them. */
  interface Scenario {
    mode: 6 | 7
    photos?: Photo[]
    options?: BatchOptions
    /** A checkpoint and batch another release left, to start from. */
    from?: { checkpoint: Checkpoint; batch: BatchSnapshot }
    /** `turn` runs one lead turn to completion, retrying it after a stop. */
    steps: ('turn' | Review | Rewrite)[]
    /** The lead; the real one unless a control replaces it. */
    lead?: typeof syntheticLeadTurn
  }

  /**
   * Runs `scenario`, dying once at `stop` if given. A turn that dies is run again with the inbox it
   * did not acknowledge, as the runtime retries it. Every checkpoint the lead saves is checked
   * against `durableRules` as it lands.
   */
  async function runScenario(scenario: Scenario, stop?: Stop) {
    const photos = scenario.photos ?? REFERENCE
    const batch = leadBatch(scenario.mode, photos, scenario.options, scenario.from?.batch)
    const input = leadInput(photos, scenario.mode)
    const calls: string[] = []
    const saves: string[] = []
    /** Each save that landed, with the top-level fields it changed. */
    const timing: string[] = []
    const broken: string[] = []
    const afterTurns: Checkpoint[] = []
    /** Where each turn's calls and the batch's writes started. */
    const turnStarts: { calls: number; writes: number }[] = []
    let stopped = false
    const die = (at: Stop['at'], index: number, when: Stop['when']) => {
      if (!stopped && stop?.at === at && stop.index === index && stop.when === when) {
        stopped = true
        throw new Crash(`stop ${when} ${at} ${index}`)
      }
    }
    const call: Call = async (name, args) => {
      const index = calls.length
      calls.push(name)
      die('call', index, 'before')
      const reply = await batch.call(name, args)
      die('call', index, 'after')
      return reply
    }
    let onDisk: DurableCheckpoint | undefined
    const final = await withCwd(async (cwd) => {
      if (scenario.from) {
        await writeFile(checkpointPath(cwd), JSON.stringify(scenario.from.checkpoint))
        onDisk = structuredClone(scenario.from.checkpoint)
      }
      await aroundSaves(
        {
          before: (save) => {
            const last = calls.length ? `call ${calls.length - 1} ${calls.at(-1)}` : 'no call'
            saves.push(`save ${save} after ${last}`)
            die('save', save, 'before')
          },
          after: async (save, path) => {
            const saved = JSON.parse(await readFile(path, 'utf8')) as DurableCheckpoint
            try {
              durableRules(onDisk, saved, scenario.mode)
            } catch (error) {
              broken.push(`save ${save}: ${(error as Error).message}`)
            }
            // TODO(#470): fields are listed in key order, so the old lead's saves compare unequal.
            const changed = Object.keys({ ...onDisk, ...saved }).filter(
              (field) =>
                JSON.stringify((onDisk as Checkpoint | undefined)?.[field]) !==
                JSON.stringify((saved as Checkpoint)[field]),
            )
            timing.push(`${saves[save]}: ${changed.join(', ') || 'nothing'}`)
            onDisk = saved
            die('save', save, 'after')
          },
        },
        async () => {
          for (const step of scenario.steps) {
            if (typeof step === 'function') {
              step(batch)
              continue
            }
            if (step !== 'turn') {
              const saved = (await savedCheckpoint(cwd))!
              const rewritten = step.rewrite(structuredClone(saved))
              await writeFile(checkpointPath(cwd), JSON.stringify(rewritten))
              onDisk = rewritten
              continue
            }
            turnStarts.push({ calls: calls.length, writes: batch.writes.length })
            for (;;) {
              try {
                await leadTurn(batch, input, cwd, scenario.lead ?? syntheticLeadTurn, call)
                break
              } catch (error) {
                if (!(error instanceof Crash)) {
                  throw error
                }
              }
            }
            afterTurns.push((await savedCheckpoint(cwd))!)
          }
        },
      )
      return (await savedCheckpoint(cwd))!
    })
    assert.ok(!stop || stopped, `the run reached ${JSON.stringify(stop)}`)
    return { batch, calls, saves, timing, broken, afterTurns, turnStarts, final }
  }

  /** Writes in `actual` beyond those in `expected`, and those it lacks, as `+write` and `-write`. */
  function writeDifference(expected: string[], actual: string[]) {
    const remaining = [...expected]
    const extra: string[] = []
    for (const write of actual) {
      const at = remaining.indexOf(write)
      if (at === -1) {
        extra.push(`+${write}`)
      } else {
        remaining.splice(at, 1)
      }
    }
    return [...extra, ...remaining.map((write) => `-${write}`)]
  }

  /** What a sweep must find: every caller pins all of it, so none can skip a check. */
  interface SweepExpected {
    /** The uninterrupted run's saves, each with the fields it changed. */
    timing: string[]
    /** Each stop whose writes differ from the uninterrupted run's, with how. */
    differences: string[]
    /** The check every run's final checkpoint must pass, after a stop or not. */
    end: (saved: Checkpoint, at: string) => void
  }

  /**
   * Runs `scenario` once uninterrupted, then dies at every tool call and every save, before and
   * after, and runs on to its end. Every checkpoint on disk must keep `durableRules`, and every
   * run's end must pass `expected.end`. The uninterrupted saves must be `expected.timing`, and the
   * stops whose writes differ must be `expected.differences`. A stop before a call reaches the
   * server loses nothing, so it must change no write. Returns the uninterrupted run.
   */
  async function sweep(scenario: Scenario, expected: SweepExpected) {
    const { end } = expected
    const clean = await runScenario(scenario)
    assert.deepEqual(clean.broken, [], 'the uninterrupted run keeps the rules')
    end(clean.final, 'uninterrupted')
    assert.deepEqual(clean.timing, expected.timing, 'the uninterrupted saves')
    const differences: string[] = []
    const points = [
      ...clean.calls.map((tool, index) => ({
        at: 'call' as const,
        index,
        label: `call ${index} ${tool}`,
      })),
      ...clean.saves.map((label, index) => ({ at: 'save' as const, index, label })),
    ]
    for (const point of points) {
      for (const when of ['before', 'after'] as const) {
        const run = await runScenario(scenario, { at: point.at, index: point.index, when })
        const at = `a stop ${when} ${point.label}`
        assert.deepEqual(run.broken, [], at)
        end(run.final, at)
        const difference = writeDifference(clean.batch.writes, run.batch.writes)
        if (point.at === 'call' && when === 'before') {
          assert.deepEqual(difference, [], at)
          assert.deepEqual(run.batch.summary(), clean.batch.summary(), at)
        } else if (difference.length) {
          differences.push(`${when} ${point.label}: ${difference.join(', ')}`)
        }
      }
    }
    assert.deepEqual(differences, expected.differences, 'the stops that change writes')
    return clean
  }

  /** The reference batch, with Review correcting a reading just before the lead first forms a lot. */
  const referenceScenario = (mode: 6 | 7): Scenario => ({
    mode,
    options: { reviewCorrectsBeforeFirstLot: true },
    steps: ['turn'],
  })

  test('the uninterrupted /6 reference turn records, plans again after a stale reply and publishes', async () => {
    const { batch, calls } = await runScenario(referenceScenario(6))
    // Review's correction makes the first call stale. The corrected reading is then only suggested
    // for the lot, which is formed from the other; the estimate is its own proposal.
    assert.deepEqual(batch.writes, [
      'record photo1#LED 0603 red',
      'refused record_observation',
      'record photo2#LED 0603 red',
      'review corrects photo1#LED 0603 red',
      'stale lot',
      'lot L1 +1 (suggested)',
      'identity L1',
      'estimate L1 5',
    ])
    assert.strictEqual(calls.filter((name) => name === 'propose_lot').length, 2)
    assert.deepEqual(batch.lotCalls, [
      { base: 3, stale: true },
      { base: 4, stale: false },
    ])
    // A `/6` identity cites the revision the lead recorded; `/6` does not check it (#386).
    assert.deepEqual(batch.summary(), {
      observations: ['photo1#LED 0603 red', 'photo2#LED 0603 red'],
      lots: ['L1: [photo2] suggested [photo1] at set 1'],
      proposals: ['identity L1 set 1 [photo2@3]', 'estimate L1 5 set 1 [photo2@3]'],
    })
  })

  test('a /6 turn stopped at any call or save resumes settled, repeating only what it could not know', async () => {
    const clean = await sweep(referenceScenario(6), {
      end: assertSettled,
      timing: [
        'save 0 after call 1 fetch_evidence: revision, lots, examined, pending, identityPublished, items, itemTexts, itemFromNote, estimateSent, selectedFrom, proposalLots, observations',
        'save 1 after call 2 record_observation: revision, observations',
        'save 2 after call 3 record_observation: observations',
        'save 3 after call 4 fetch_evidence: items, itemTexts, itemFromNote',
        'save 4 after call 5 record_observation: revision, observations',
        'save 5 after call 9 read_batch: observations',
        'save 6 after call 10 propose_lot: revision, lots, pending, observations',
        'save 7 after call 10 propose_lot: examined',
        'save 8 after call 10 propose_lot: nothing',
        'save 9 after call 13 propose: identityPublished, selectedFrom, proposalLots',
        'save 10 after call 16 propose: pending, estimateSent, observations',
      ],
      differences: [
        'after call 2 record_observation: +record photo1#LED 0603 red',
        'after call 3 record_observation: +refused record_observation',
        'after call 5 record_observation: +record photo2#LED 0603 red',
        'after call 10 propose_lot: +lot L2 +1 (suggested), +identity L2, +estimate L2 5, -identity L1, -estimate L1 5',
        'after call 13 propose: +identity L1',
        'after call 16 propose: +estimate L1 5',
        'before save 1 after call 2 record_observation: +record photo1#LED 0603 red',
        'before save 2 after call 3 record_observation: +refused record_observation',
        'before save 4 after call 5 record_observation: +record photo2#LED 0603 red',
        'before save 6 after call 10 propose_lot: +lot L2 +1 (suggested), +identity L2, +estimate L2 5, -identity L1, -estimate L1 5',
        'before save 9 after call 13 propose: +identity L1',
        'before save 10 after call 16 propose: +estimate L1 5',
      ],
    })
    assert.deepEqual(clean.saves, [
      'save 0 after call 1 fetch_evidence',
      'save 1 after call 2 record_observation',
      'save 2 after call 3 record_observation',
      'save 3 after call 4 fetch_evidence',
      'save 4 after call 5 record_observation',
      'save 5 after call 9 read_batch',
      'save 6 after call 10 propose_lot',
      'save 7 after call 10 propose_lot',
      'save 8 after call 10 propose_lot',
      'save 9 after call 13 propose',
      'save 10 after call 16 propose',
    ])
  })

  test('the uninterrupted /7 reference turn plans around the corrected reading', async () => {
    const { batch } = await runScenario(referenceScenario(7))
    // The corrected reading is the operator's, so the identity cites only the other.
    assert.deepEqual(batch.writes, [
      'record photo1#LED 0603 red',
      'refused record_observation',
      'record photo2#LED 0603 red',
      'review corrects photo1#LED 0603 red',
      'stale lot',
      'lot L1 +1 (suggested)',
      'identity L1 with 5',
    ])
    assert.deepEqual(batch.summary(), {
      observations: ['photo1#LED 0603 red', 'photo2#LED 0603 red'],
      lots: ['L1: [photo2] suggested [photo1] at set 1'],
      proposals: ['identity L1 5 set 1 [photo2@3]'],
    })
  })

  test('a /7 turn stopped at any call or save resumes settled and never saves half an identity', async () => {
    const clean = await sweep(referenceScenario(7), {
      end: assertSettled,
      timing: [
        'save 0 after call 1 fetch_evidence: revision, lots, examined, pending, identityPublished, items, itemTexts, itemFromNote, estimateSent, selectedFrom, proposalLots, observations',
        'save 1 after call 2 record_observation: revision, observations',
        'save 2 after call 3 record_observation: observations',
        'save 3 after call 4 fetch_evidence: items, itemTexts, itemFromNote',
        'save 4 after call 5 record_observation: revision, observations',
        'save 5 after call 7 read_batch: observations',
        'save 6 after call 8 propose_lot: revision, lots, pending, observations',
        'save 7 after call 8 propose_lot: examined',
        'save 8 after call 8 propose_lot: nothing',
        'save 9 after call 10 propose: pending, identityPublished, selectedFrom, proposalLots, observations',
      ],
      differences: [
        'after call 2 record_observation: +record photo1#LED 0603 red',
        'after call 3 record_observation: +refused record_observation',
        'after call 5 record_observation: +record photo2#LED 0603 red',
        'after call 8 propose_lot: +lot L2 +1 (suggested), +identity L2 with 5, -identity L1 with 5',
        'after call 10 propose: +identity L1 with 5',
        'before save 1 after call 2 record_observation: +record photo1#LED 0603 red',
        'before save 2 after call 3 record_observation: +refused record_observation',
        'before save 4 after call 5 record_observation: +record photo2#LED 0603 red',
        'before save 6 after call 8 propose_lot: +lot L2 +1 (suggested), +identity L2 with 5, -identity L1 with 5',
        'before save 9 after call 10 propose: +identity L1 with 5',
      ],
    })
    assert.deepEqual(clean.saves, [
      'save 0 after call 1 fetch_evidence',
      'save 1 after call 2 record_observation',
      'save 2 after call 3 record_observation',
      'save 3 after call 4 fetch_evidence',
      'save 4 after call 5 record_observation',
      'save 5 after call 7 read_batch',
      'save 6 after call 8 propose_lot',
      'save 7 after call 8 propose_lot',
      'save 8 after call 8 propose_lot',
      'save 9 after call 10 propose',
    ])
  })

  /** Review removes a photo after the lot settles, then undoes it a turn later. */
  const removalScenario = (mode: 6 | 7, removed: Photo): Scenario => ({
    mode,
    steps: [
      'turn',
      (batch) => batch.removeEvidence(removed.evidenceId),
      'turn',
      (batch) => batch.restoreEvidence(removed.evidenceId),
      'turn',
    ],
  })

  const citedBy = (saved: Checkpoint) =>
    (saved.identityPublished as string[]).map((key) => key.split('@')[2])

  test('a /7 lot keeps its readings and states its identity again through removal and Undo', async () => {
    const { batch, afterTurns } = await runScenario(removalScenario(7, REFERENCE[1]))
    const [settled, waiting, restored] = afterTurns
    const [lot] = Object.values(settled.lots as Record<string, string>)
    const placed = Object.values(settled.observations as Record<string, Reply | null>).filter(
      (observation) => observation !== null,
    )
    const [first, second] = placed.map((observation) => String(observation.id))
    assertSettled(settled, 'settled')
    // The identity is stated again from the reading still there, replacing the lot's one key; the
    // lot stays pending for Undo, and every reading keeps its lot.
    assert.deepEqual(citedBy(waiting), [first])
    assert.deepEqual(waiting.pending, [lot])
    assert.ok(
      Object.values(waiting.observations as Record<string, Reply | null>)
        .filter((observation) => observation !== null)
        .every((observation) => observation.lotId === lot),
    )
    // Undo restores it: the lot states its identity from both readings again and settles.
    assertSettled(restored, 'restored')
    assert.deepEqual(citedBy(restored), [[first, second].sort().join(',')])
    assert.deepEqual(batch.summary().proposals, [
      'identity L1 5 set 2 [photo1@2 photo2@3] stale',
      'identity L1 5 set 2 [photo1@2]',
      'identity L1 5 set 2 [photo1@2 photo2@3]',
    ])
  })

  test('a /7 removal and Undo stopped at any call or save keeps every checkpoint whole', async () => {
    const clean = await sweep(removalScenario(7, REFERENCE[1]), {
      end: assertSettled,
      timing: [
        'save 0 after call 1 fetch_evidence: revision, lots, examined, pending, identityPublished, items, itemTexts, itemFromNote, estimateSent, selectedFrom, proposalLots, observations',
        'save 1 after call 2 record_observation: revision, observations',
        'save 2 after call 3 record_observation: observations',
        'save 3 after call 4 fetch_evidence: items, itemTexts, itemFromNote',
        'save 4 after call 5 record_observation: revision, observations',
        'save 5 after call 6 propose_lot: revision, lots, pending, observations',
        'save 6 after call 6 propose_lot: examined',
        'save 7 after call 6 propose_lot: nothing',
        'save 8 after call 8 propose: pending, identityPublished, selectedFrom, proposalLots, observations',
        'save 9 after call 9 read_batch: revision',
        'save 10 after call 9 read_batch: pending, identityPublished',
        'save 11 after call 12 propose: identityPublished, selectedFrom, proposalLots',
        'save 12 after call 13 read_batch: revision',
        'save 13 after call 13 read_batch: nothing',
        'save 14 after call 15 propose: pending, identityPublished, selectedFrom, proposalLots',
      ],
      differences: [
        'after call 2 record_observation: +record photo1#LED 0603 red',
        'after call 3 record_observation: +refused record_observation',
        'after call 5 record_observation: +record photo2#LED 0603 red',
        'after call 6 propose_lot: +lot L2 +2, +identity L2 with 5, +identity L2 with 5, +identity L2 with 5, -identity L1 with 5, -identity L1 with 5, -identity L1 with 5',
        'after call 8 propose: +identity L1 with 5',
        'after call 12 propose: +identity L1 with 5',
        'after call 15 propose: +identity L1 with 5',
        'before save 1 after call 2 record_observation: +record photo1#LED 0603 red',
        'before save 2 after call 3 record_observation: +refused record_observation',
        'before save 4 after call 5 record_observation: +record photo2#LED 0603 red',
        'before save 5 after call 6 propose_lot: +lot L2 +2, +identity L2 with 5, +identity L2 with 5, +identity L2 with 5, -identity L1 with 5, -identity L1 with 5, -identity L1 with 5',
        'before save 8 after call 8 propose: +identity L1 with 5',
        'before save 11 after call 12 propose: +identity L1 with 5',
        'before save 14 after call 15 propose: +identity L1 with 5',
      ],
    })
    assert.strictEqual(clean.saves.length, 15)
  })

  test('a /6 lot states its identity and estimate again from what removal leaves, and its identity after Undo', async () => {
    const { batch, afterTurns } = await runScenario(removalScenario(6, REFERENCE[0]))
    const [settled, waiting, restored] = afterTurns
    const [first, second] = Object.values(settled.observations as Record<string, Reply | null>)
      .filter((observation) => observation !== null)
      .map((observation) => String(observation.id))
    const estimateFrom = (saved: Checkpoint) =>
      Object.values(saved.estimateSent as Record<string, { from: string }>).map((each) => each.from)
    assertSettled(settled, 'settled')
    assert.deepEqual(citedBy(settled), [`${first},${second}`])
    // Both relied on the removed reading, so both are stated again from the other one.
    assert.deepEqual(citedBy(waiting), [second])
    assert.deepEqual(estimateFrom(waiting), [second])
    assert.strictEqual((waiting.pending as string[]).length, 1)
    // Undo: the identity cites both again; the estimate's reading never changed.
    assertSettled(restored, 'restored')
    assert.deepEqual(citedBy(restored), [`${first},${second}`])
    assert.deepEqual(estimateFrom(restored), [second])
    assert.deepEqual(batch.writes, [
      'record photo1#LED 0603 red',
      'refused record_observation',
      'record photo2#LED 0603 red',
      'lot L1 +2 estimate 5',
      'identity L1',
      'estimate L1 5',
      'review removes photo1',
      'identity L1',
      'estimate L1 5',
      'review restores photo1',
      'identity L1',
    ])
  })

  test('a /6 removal and Undo stopped at any call or save keeps every checkpoint whole', async () => {
    const clean = await sweep(removalScenario(6, REFERENCE[0]), {
      end: assertSettled,
      timing: [
        'save 0 after call 1 fetch_evidence: revision, lots, examined, pending, identityPublished, items, itemTexts, itemFromNote, estimateSent, selectedFrom, proposalLots, observations',
        'save 1 after call 2 record_observation: revision, observations',
        'save 2 after call 3 record_observation: observations',
        'save 3 after call 4 fetch_evidence: items, itemTexts, itemFromNote',
        'save 4 after call 5 record_observation: revision, observations',
        'save 5 after call 8 propose_lot: revision, lots, pending, observations',
        'save 6 after call 8 propose_lot: examined',
        'save 7 after call 8 propose_lot: nothing',
        'save 8 after call 12 propose: identityPublished, selectedFrom, proposalLots',
        'save 9 after call 16 propose: pending, estimateSent, observations',
        'save 10 after call 17 read_batch: nothing',
        'save 11 after call 17 read_batch: pending',
        'save 12 after call 18 read_batch: identityPublished, estimateSent',
        'save 13 after call 20 propose: identityPublished, selectedFrom, proposalLots',
        'save 14 after call 23 propose: estimateSent',
        'save 15 after call 24 read_batch: nothing',
        'save 16 after call 24 read_batch: nothing',
        'save 17 after call 29 propose: identityPublished, selectedFrom, proposalLots',
        'save 18 after call 29 propose: pending',
      ],
      differences: [
        'after call 2 record_observation: +record photo1#LED 0603 red',
        'after call 3 record_observation: +refused record_observation',
        'after call 5 record_observation: +record photo2#LED 0603 red',
        'after call 8 propose_lot: +lot L2 +2 estimate 5, +identity L2, +estimate L2 5, +identity L2, +estimate L2 5, +identity L2, -identity L1, -estimate L1 5, -identity L1, -estimate L1 5, -identity L1',
        'after call 12 propose: +identity L1',
        'after call 16 propose: +estimate L1 5',
        'after call 20 propose: +identity L1',
        'after call 23 propose: +estimate L1 5',
        'after call 29 propose: +identity L1',
        'before save 1 after call 2 record_observation: +record photo1#LED 0603 red',
        'before save 2 after call 3 record_observation: +refused record_observation',
        'before save 4 after call 5 record_observation: +record photo2#LED 0603 red',
        'before save 5 after call 8 propose_lot: +lot L2 +2 estimate 5, +identity L2, +estimate L2 5, +identity L2, +estimate L2 5, +identity L2, -identity L1, -estimate L1 5, -identity L1, -estimate L1 5, -identity L1',
        'before save 8 after call 12 propose: +identity L1',
        'before save 9 after call 16 propose: +estimate L1 5',
        'before save 13 after call 20 propose: +identity L1',
        'before save 14 after call 23 propose: +estimate L1 5',
        'before save 17 after call 29 propose: +identity L1',
      ],
    })
    assert.strictEqual(clean.saves.length, 19)
  })

  /** A `/6` estimate proposal, as against an identity. */
  const isEstimate = (name: string, args: Record<string, unknown>) =>
    name === 'propose' && (args.proposal as { quantity?: unknown }).quantity !== undefined

  /**
   * Review removes the counted photo, then undoes it, which leaves a `/6` estimate owed while the
   * earlier one is still recorded; it removes the photo again just before that estimate.
   */
  const estimateRefusedScenario: Scenario = {
    mode: 6,
    steps: [
      'turn',
      (batch) => batch.removeEvidence(REFERENCE[1].evidenceId),
      'turn',
      (batch) => {
        batch.restoreEvidence(REFERENCE[1].evidenceId)
        batch.reviewBefore(isEstimate, () => batch.removeEvidence(REFERENCE[1].evidenceId))
      },
      'turn',
      (batch) => batch.restoreEvidence(REFERENCE[1].evidenceId),
      'turn',
    ],
  }

  test('a /6 estimate refused for a removal forgets its identity and the earlier estimate together', async () => {
    const { batch, afterTurns } = await runScenario(estimateRefusedScenario)
    assert.deepEqual(batch.writes, [
      'record photo1#LED 0603 red',
      'refused record_observation',
      'record photo2#LED 0603 red',
      'lot L1 +2 estimate 5',
      'identity L1',
      'estimate L1 5',
      'review removes photo2',
      'identity L1',
      'estimate L1 5',
      'review restores photo2',
      'identity L1',
      'review removes photo2',
      'refused removed proposal',
      'identity L1',
      'estimate L1 5',
      'review restores photo2',
      'identity L1',
      'estimate L1 5',
    ])
    const [first, second] = [1, 2].map((each) => pinnedId('d', each))
    // The turn the estimate is refused in states the identity again from the photo left.
    assert.deepEqual(afterTurns.map(citedBy), [
      [`${first},${second}`],
      [first],
      [first],
      [`${first},${second}`],
    ])
  })

  test('a /6 estimate refused for a removal, stopped at any call or save, keeps every checkpoint whole', async () => {
    const clean = await sweep(estimateRefusedScenario, {
      end: assertSettled,
      timing: [
        'save 0 after call 1 fetch_evidence: revision, lots, examined, pending, identityPublished, items, itemTexts, itemFromNote, estimateSent, selectedFrom, proposalLots, observations',
        'save 1 after call 2 record_observation: revision, observations',
        'save 2 after call 3 record_observation: observations',
        'save 3 after call 4 fetch_evidence: items, itemTexts, itemFromNote',
        'save 4 after call 5 record_observation: revision, observations',
        'save 5 after call 8 propose_lot: revision, lots, pending, observations',
        'save 6 after call 8 propose_lot: examined',
        'save 7 after call 8 propose_lot: nothing',
        'save 8 after call 12 propose: identityPublished, selectedFrom, proposalLots',
        'save 9 after call 16 propose: pending, estimateSent, observations',
        'save 10 after call 17 read_batch: nothing',
        'save 11 after call 17 read_batch: pending',
        'save 12 after call 18 read_batch: identityPublished, estimateSent',
        'save 13 after call 20 propose: identityPublished, selectedFrom, proposalLots',
        'save 14 after call 23 propose: estimateSent',
        'save 15 after call 24 read_batch: nothing',
        'save 16 after call 24 read_batch: nothing',
        'save 17 after call 29 propose: identityPublished, selectedFrom, proposalLots',
        'save 18 after call 33 propose: identityPublished, estimateSent',
        'save 19 after call 36 propose: identityPublished, selectedFrom, proposalLots',
        'save 20 after call 39 propose: estimateSent',
        'save 21 after call 40 read_batch: nothing',
        'save 22 after call 40 read_batch: nothing',
        'save 23 after call 45 propose: identityPublished, selectedFrom, proposalLots',
        'save 24 after call 49 propose: pending, estimateSent',
      ],
      differences: [
        'after call 2 record_observation: +record photo1#LED 0603 red',
        'after call 3 record_observation: +refused record_observation',
        'after call 5 record_observation: +record photo2#LED 0603 red',
        'after call 8 propose_lot: +lot L2 +2 estimate 5, +identity L2, +estimate L2 5, +identity L2, +estimate L2 5, +identity L2, +identity L2, +estimate L2 5, +identity L2, +estimate L2 5, -identity L1, -estimate L1 5, -identity L1, -estimate L1 5, -identity L1, -identity L1, -estimate L1 5, -identity L1, -estimate L1 5',
        'after call 12 propose: +identity L1',
        'after call 16 propose: +estimate L1 5',
        'after call 20 propose: +identity L1',
        'after call 23 propose: +estimate L1 5',
        'after call 29 propose: +identity L1',
        'after call 33 propose: -estimate L1 5',
        'after call 36 propose: +identity L1',
        'after call 39 propose: +estimate L1 5',
        'after call 45 propose: +identity L1',
        'after call 49 propose: +estimate L1 5',
        'before save 1 after call 2 record_observation: +record photo1#LED 0603 red',
        'before save 2 after call 3 record_observation: +refused record_observation',
        'before save 4 after call 5 record_observation: +record photo2#LED 0603 red',
        'before save 5 after call 8 propose_lot: +lot L2 +2 estimate 5, +identity L2, +estimate L2 5, +identity L2, +estimate L2 5, +identity L2, +identity L2, +estimate L2 5, +identity L2, +estimate L2 5, -identity L1, -estimate L1 5, -identity L1, -estimate L1 5, -identity L1, -identity L1, -estimate L1 5, -identity L1, -estimate L1 5',
        'before save 8 after call 12 propose: +identity L1',
        'before save 9 after call 16 propose: +estimate L1 5',
        'before save 13 after call 20 propose: +identity L1',
        'before save 14 after call 23 propose: +estimate L1 5',
        'before save 17 after call 29 propose: +identity L1',
        'before save 18 after call 33 propose: -estimate L1 5',
        'before save 19 after call 36 propose: +identity L1',
        'before save 20 after call 39 propose: +estimate L1 5',
        'before save 23 after call 45 propose: +identity L1',
        'before save 24 after call 49 propose: +estimate L1 5',
      ],
    })
    // Stopped after the refusal, the resumed turn finds the earlier estimate still current, since
    // it relies only on the photo left, so it sends one estimate fewer.
    // The save after call 33 is `forgetRemoved`: the identity and the estimate go together.
    assert.strictEqual(clean.saves.length, 25)
  })

  test('items are saved when first read, before any of them is recorded', async () => {
    const batch = leadBatch(6, REFERENCE)
    const seen: unknown[] = []
    await withCwd(async (cwd) => {
      const watching: Call = async (name, args) => {
        if (name === 'record_observation') {
          seen.push((await savedCheckpoint(cwd))?.items)
        }
        return batch.call(name, args)
      }
      await leadTurn(batch, leadInput(REFERENCE, 6), cwd, syntheticLeadTurn, watching)
    })
    assert.deepEqual(seen[0], {
      [REFERENCE[0].versionId]: [
        { marking: 'LED 0603 red', quantity: '5' },
        { marking: OVERLONG_MARKING },
      ],
    })
  })

  test('photos examined this turn are saved before publication reads the batch', async () => {
    const batch = leadBatch(7, REFERENCE)
    let reads = 0
    let examinedAtPublication: unknown
    await withCwd(async (cwd) => {
      // The opening read, then publication's.
      const watching: Call = async (name, args) => {
        if (name === 'read_batch') {
          reads += 1
          if (reads === 2) {
            examinedAtPublication = (await savedCheckpoint(cwd))?.examined
          }
        }
        return batch.call(name, args)
      }
      await leadTurn(batch, leadInput(REFERENCE, 7), cwd, syntheticLeadTurn, watching)
    })
    assert.deepEqual(
      examinedAtPublication,
      REFERENCE.map((each) => each.versionId),
    )
  })

  test('a turn that changes nothing still saves its checkpoint, twice', async () => {
    const batch = leadBatch(7, REFERENCE)
    const input = leadInput(REFERENCE, 7)
    await withCwd(async (cwd) => {
      await leadTurn(batch, input, cwd, syntheticLeadTurn)
      // A `/7` identity's estimate advances the batch, so the next turn saves the newer revision.
      await leadTurn(batch, input, cwd, syntheticLeadTurn)
      // An altered file is not a checkpoint any turn writes, so only a save replaces it.
      const settled = await readFile(checkpointPath(cwd), 'utf8')
      await writeFile(checkpointPath(cwd), settled.replace('"revision":"', '"revision":"0'))
      const saved: unknown[] = []
      await aroundSaves(
        { after: async (_save, path) => void saved.push(JSON.parse(await readFile(path, 'utf8'))) },
        () => leadTurn(batch, input, cwd, syntheticLeadTurn),
      )
      assert.strictEqual(await readFile(checkpointPath(cwd), 'utf8'), settled)
      // Once when its photos are examined, and once when its notices are applied.
      assert.strictEqual(saved.length, 2)
    })
  })

  /**
   * The turn after the reference batch's first, from a checkpoint `change` makes of the one that
   * turn saved, with Review's `between` actions first. Returns what the resumed turn called, wrote
   * and saved. The scenario is also swept against `expected`, so the resumed turn keeps
   * `durableRules` and its save timing wherever it stops.
   */
  async function nextTurnAfter(
    mode: 6 | 7,
    change: (saved: Checkpoint) => Checkpoint,
    expected: SweepExpected,
    between: Review[] = [],
  ) {
    const scenario: Scenario = { mode, steps: ['turn', ...between, { rewrite: change }, 'turn'] }
    const run = await runScenario(scenario)
    const start = run.turnStarts[1]
    await sweep(scenario, expected)
    return {
      saved: run.final,
      calls: run.calls.slice(start.calls),
      writes: run.batch.writes.slice(start.writes),
    }
  }

  test('a missing checkpoint starts afresh and examines every sealed photo', async () => {
    const { final } = await runScenario({ mode: 6, steps: ['turn'] })
    assert.deepEqual(
      final.examined,
      REFERENCE.map((each) => each.versionId),
    )
    assert.strictEqual(Object.keys(final.items as object).length, 2)
  })

  /** Drops `examined`, as a checkpoint from before it was kept. */
  const withoutExamined = (saved: Checkpoint) => {
    delete saved.examined
    return saved
  }

  /** The sweep of the turn after a checkpoint without `examined`: the backfill is saved after its read. */
  const WITHOUT_EXAMINED: SweepExpected = {
    end: assertSettled,
    timing: [
      'save 0 after call 1 fetch_evidence: revision, lots, examined, pending, identityPublished, items, itemTexts, itemFromNote, estimateSent, selectedFrom, proposalLots, observations',
      'save 1 after call 2 record_observation: revision, observations',
      'save 2 after call 3 record_observation: observations',
      'save 3 after call 4 fetch_evidence: items, itemTexts, itemFromNote',
      'save 4 after call 5 record_observation: revision, observations',
      'save 5 after call 8 propose_lot: revision, lots, pending, observations',
      'save 6 after call 8 propose_lot: examined',
      'save 7 after call 8 propose_lot: nothing',
      'save 8 after call 12 propose: identityPublished, selectedFrom, proposalLots',
      'save 9 after call 16 propose: pending, estimateSent, observations',
      'save 10 after call 17 read_batch: examined',
      'save 11 after call 17 read_batch: nothing',
    ],
    differences: [
      'after call 2 record_observation: +record photo1#LED 0603 red',
      'after call 3 record_observation: +refused record_observation',
      'after call 5 record_observation: +record photo2#LED 0603 red',
      'after call 8 propose_lot: +lot L2 +2 estimate 5, +identity L2, +estimate L2 5, -identity L1, -estimate L1 5',
      'after call 12 propose: +identity L1',
      'after call 16 propose: +estimate L1 5',
      'before save 1 after call 2 record_observation: +record photo1#LED 0603 red',
      'before save 2 after call 3 record_observation: +refused record_observation',
      'before save 4 after call 5 record_observation: +record photo2#LED 0603 red',
      'before save 5 after call 8 propose_lot: +lot L2 +2 estimate 5, +identity L2, +estimate L2 5, -identity L1, -estimate L1 5',
      'before save 8 after call 12 propose: +identity L1',
      'before save 9 after call 16 propose: +estimate L1 5',
    ],
  }

  test('a checkpoint without examined photos takes the sealed photos as examined', async () => {
    const { calls, saved, writes } = await nextTurnAfter(6, withoutExamined, WITHOUT_EXAMINED)
    // No photo is fetched to be examined: the turn reads the batch and has nothing to publish.
    assert.deepEqual(calls, ['read_batch'])
    assert.deepEqual(writes, [])
    assert.deepEqual(
      saved.examined,
      REFERENCE.map((each) => each.versionId),
    )
  })

  test('the save sweep fails a lead that saves the examined backfill as it loads', async () => {
    // The control: the same lead, but one save onto the checkpoint lands before its opening read.
    const eager: typeof syntheticLeadTurn = async (call, input, cwd, inbox) => {
      const saved = await savedCheckpoint(cwd)
      if (saved && !('examined' in saved)) {
        const beside = `${checkpointPath(cwd)}.eager`
        await writeFile(
          beside,
          JSON.stringify({ ...saved, examined: REFERENCE.map((each) => each.versionId) }),
        )
        await rename(beside, checkpointPath(cwd))
      }
      return syntheticLeadTurn(call, input, cwd, inbox)
    }
    const scenario: Scenario = {
      mode: 6,
      steps: ['turn', { rewrite: withoutExamined }, 'turn'],
      lead: eager,
    }
    await expect(sweep(scenario, WITHOUT_EXAMINED)).rejects.toThrow(/the uninterrupted saves/)
  })

  test('a checkpoint from before the newer maps gets them empty and keeps its observations', async () => {
    const { saved, writes } = await nextTurnAfter(
      7,
      (saved) => {
        for (const field of [
          'items',
          'itemTexts',
          'itemFromNote',
          'proposalLots',
          'selectedFrom',
          'estimateSent',
        ]) {
          delete saved[field]
        }
        return saved
      },
      {
        end: (saved, at) => assertSettled(saved, at, false),
        timing: [
          'save 0 after call 1 fetch_evidence: revision, lots, examined, pending, identityPublished, items, itemTexts, itemFromNote, estimateSent, selectedFrom, proposalLots, observations',
          'save 1 after call 2 record_observation: revision, observations',
          'save 2 after call 3 record_observation: observations',
          'save 3 after call 4 fetch_evidence: items, itemTexts, itemFromNote',
          'save 4 after call 5 record_observation: revision, observations',
          'save 5 after call 6 propose_lot: revision, lots, pending, observations',
          'save 6 after call 6 propose_lot: examined',
          'save 7 after call 6 propose_lot: nothing',
          'save 8 after call 8 propose: pending, identityPublished, selectedFrom, proposalLots, observations',
          'save 9 after call 9 read_batch: revision, items, itemTexts, itemFromNote, estimateSent, selectedFrom, proposalLots',
          'save 10 after call 9 read_batch: nothing',
        ],
        differences: [
          'after call 2 record_observation: +record photo1#LED 0603 red',
          'after call 3 record_observation: +refused record_observation',
          'after call 5 record_observation: +record photo2#LED 0603 red',
          'after call 6 propose_lot: +lot L2 +2, +identity L2 with 5, -identity L1 with 5',
          'after call 8 propose: +identity L1 with 5',
          'before save 1 after call 2 record_observation: +record photo1#LED 0603 red',
          'before save 2 after call 3 record_observation: +refused record_observation',
          'before save 4 after call 5 record_observation: +record photo2#LED 0603 red',
          'before save 5 after call 6 propose_lot: +lot L2 +2, +identity L2 with 5, -identity L1 with 5',
          'before save 8 after call 8 propose: +identity L1 with 5',
        ],
      },
    )
    // Nothing new to publish: the identity it stated is unchanged.
    assert.deepEqual(writes, [])
    for (const field of ['items', 'itemTexts', 'itemFromNote', 'proposalLots', 'selectedFrom']) {
      assert.deepEqual(saved[field], {}, field)
    }
    assert.deepEqual(saved.estimateSent, {})
    assert.strictEqual(Object.keys(saved.observations as object).length, 3)
  })

  test('readings without their source text are taken as read from it and kept so', async () => {
    const { saved, writes } = await nextTurnAfter(
      6,
      (saved) => {
        for (const observation of Object.values(
          saved.observations as Record<string, Reply | null>,
        )) {
          if (observation) {
            delete observation.readFrom
            delete observation.fromNote
          }
        }
        return saved
      },
      {
        end: assertSettled,
        timing: [
          'save 0 after call 1 fetch_evidence: revision, lots, examined, pending, identityPublished, items, itemTexts, itemFromNote, estimateSent, selectedFrom, proposalLots, observations',
          'save 1 after call 2 record_observation: revision, observations',
          'save 2 after call 3 record_observation: observations',
          'save 3 after call 4 fetch_evidence: items, itemTexts, itemFromNote',
          'save 4 after call 5 record_observation: revision, observations',
          'save 5 after call 8 propose_lot: revision, lots, pending, observations',
          'save 6 after call 8 propose_lot: examined',
          'save 7 after call 8 propose_lot: nothing',
          'save 8 after call 12 propose: identityPublished, selectedFrom, proposalLots',
          'save 9 after call 16 propose: pending, estimateSent, observations',
          'save 10 after call 17 read_batch: nothing',
          'save 11 after call 17 read_batch: nothing',
        ],
        differences: [
          'after call 2 record_observation: +record photo1#LED 0603 red',
          'after call 3 record_observation: +refused record_observation',
          'after call 5 record_observation: +record photo2#LED 0603 red',
          'after call 8 propose_lot: +lot L2 +2 estimate 5, +identity L2, +estimate L2 5, -identity L1, -estimate L1 5',
          'after call 12 propose: +identity L1',
          'after call 16 propose: +estimate L1 5',
          'before save 1 after call 2 record_observation: +record photo1#LED 0603 red',
          'before save 2 after call 3 record_observation: +refused record_observation',
          'before save 4 after call 5 record_observation: +record photo2#LED 0603 red',
          'before save 5 after call 8 propose_lot: +lot L2 +2 estimate 5, +identity L2, +estimate L2 5, -identity L1, -estimate L1 5',
          'before save 8 after call 12 propose: +identity L1',
          'before save 9 after call 16 propose: +estimate L1 5',
        ],
      },
    )
    assert.deepEqual(writes, [])
    for (const observation of Object.values(saved.observations as Record<string, Reply | null>)) {
      assert.strictEqual(observation === null || !('readFrom' in observation), true)
    }
  })

  test("an earlier release's estimate marks become the sent estimate, with no key", async () => {
    const { saved, writes } = await nextTurnAfter(
      6,
      (saved) => {
        const [lot, sent] = Object.entries(
          saved.estimateSent as Record<string, { from: string }>,
        )[0]
        delete saved.estimateSent
        return {
          ...saved,
          estimateFrom: { [lot]: sent.from },
          estimateDue: [lot],
          estimatePending: { [lot]: true },
        }
      },
      {
        end: assertSettled,
        timing: [
          'save 0 after call 1 fetch_evidence: revision, lots, examined, pending, identityPublished, items, itemTexts, itemFromNote, estimateSent, selectedFrom, proposalLots, observations',
          'save 1 after call 2 record_observation: revision, observations',
          'save 2 after call 3 record_observation: observations',
          'save 3 after call 4 fetch_evidence: items, itemTexts, itemFromNote',
          'save 4 after call 5 record_observation: revision, observations',
          'save 5 after call 8 propose_lot: revision, lots, pending, observations',
          'save 6 after call 8 propose_lot: examined',
          'save 7 after call 8 propose_lot: nothing',
          'save 8 after call 12 propose: identityPublished, selectedFrom, proposalLots',
          'save 9 after call 16 propose: pending, estimateSent, observations',
          'save 10 after call 17 read_batch: estimateFrom, estimateDue, estimatePending, estimateSent',
          'save 11 after call 17 read_batch: nothing',
        ],
        differences: [
          'after call 2 record_observation: +record photo1#LED 0603 red',
          'after call 3 record_observation: +refused record_observation',
          'after call 5 record_observation: +record photo2#LED 0603 red',
          'after call 8 propose_lot: +lot L2 +2 estimate 5, +identity L2, +estimate L2 5, -identity L1, -estimate L1 5',
          'after call 12 propose: +identity L1',
          'after call 16 propose: +estimate L1 5',
          'before save 1 after call 2 record_observation: +record photo1#LED 0603 red',
          'before save 2 after call 3 record_observation: +refused record_observation',
          'before save 4 after call 5 record_observation: +record photo2#LED 0603 red',
          'before save 5 after call 8 propose_lot: +lot L2 +2 estimate 5, +identity L2, +estimate L2 5, -identity L1, -estimate L1 5',
          'before save 8 after call 12 propose: +identity L1',
          'before save 9 after call 16 propose: +estimate L1 5',
        ],
      },
    )
    // The estimate's reading is unchanged, so no estimate is owed.
    assert.deepEqual(writes, [])
    const [, sent] = Object.entries(saved.estimateSent as Record<string, unknown>)[0]
    assert.deepEqual(Object.keys(sent as object).sort(), ['from', 'key'])
    assert.strictEqual((sent as { key: string }).key, '')
    for (const field of ['estimateFrom', 'estimateDue', 'estimatePending']) {
      assert.strictEqual(field in saved, false, field)
    }
  })

  test('a count the quantity contract refuses is dropped on load', async () => {
    const { saved } = await nextTurnAfter(
      6,
      (saved) => {
        for (const items of Object.values(saved.items as Record<string, Reply[]>)) {
          items.forEach((item) => item.quantity && (item.quantity = '05'))
        }
        for (const observation of Object.values(
          saved.observations as Record<string, Reply | null>,
        )) {
          if (observation?.quantity) {
            observation.quantity = '05'
          }
        }
        return saved
      },
      {
        end: assertSettled,
        timing: [
          'save 0 after call 1 fetch_evidence: revision, lots, examined, pending, identityPublished, items, itemTexts, itemFromNote, estimateSent, selectedFrom, proposalLots, observations',
          'save 1 after call 2 record_observation: revision, observations',
          'save 2 after call 3 record_observation: observations',
          'save 3 after call 4 fetch_evidence: items, itemTexts, itemFromNote',
          'save 4 after call 5 record_observation: revision, observations',
          'save 5 after call 8 propose_lot: revision, lots, pending, observations',
          'save 6 after call 8 propose_lot: examined',
          'save 7 after call 8 propose_lot: nothing',
          'save 8 after call 12 propose: identityPublished, selectedFrom, proposalLots',
          'save 9 after call 16 propose: pending, estimateSent, observations',
          'save 10 after call 17 read_batch: items, observations',
          'save 11 after call 17 read_batch: nothing',
        ],
        differences: [
          'after call 2 record_observation: +record photo1#LED 0603 red',
          'after call 3 record_observation: +refused record_observation',
          'after call 5 record_observation: +record photo2#LED 0603 red',
          'after call 8 propose_lot: +lot L2 +2 estimate 5, +identity L2, +estimate L2 5, -identity L1, -estimate L1 5',
          'after call 12 propose: +identity L1',
          'after call 16 propose: +estimate L1 5',
          'before save 1 after call 2 record_observation: +record photo1#LED 0603 red',
          'before save 2 after call 3 record_observation: +refused record_observation',
          'before save 4 after call 5 record_observation: +record photo2#LED 0603 red',
          'before save 5 after call 8 propose_lot: +lot L2 +2 estimate 5, +identity L2, +estimate L2 5, -identity L1, -estimate L1 5',
          'before save 8 after call 12 propose: +identity L1',
          'before save 9 after call 16 propose: +estimate L1 5',
        ],
      },
    )
    const quantities = [
      ...Object.values(saved.items as Record<string, Reply[]>).flat(),
      ...Object.values(saved.observations as Record<string, Reply | null>),
    ].filter((item) => item && 'quantity' in item)
    assert.deepEqual(quantities, [])
  })

  test("an earlier release's identity key, with the set version only, is stated again", async () => {
    const { saved, writes } = await nextTurnAfter(
      6,
      (saved) => {
        const keys = saved.identityPublished as string[]
        saved.identityPublished = keys.map((key) => key.split('@').slice(0, 2).join('@'))
        return saved
      },
      {
        end: assertSettled,
        timing: [
          'save 0 after call 1 fetch_evidence: revision, lots, examined, pending, identityPublished, items, itemTexts, itemFromNote, estimateSent, selectedFrom, proposalLots, observations',
          'save 1 after call 2 record_observation: revision, observations',
          'save 2 after call 3 record_observation: observations',
          'save 3 after call 4 fetch_evidence: items, itemTexts, itemFromNote',
          'save 4 after call 5 record_observation: revision, observations',
          'save 5 after call 8 propose_lot: revision, lots, pending, observations',
          'save 6 after call 8 propose_lot: examined',
          'save 7 after call 8 propose_lot: nothing',
          'save 8 after call 12 propose: identityPublished, selectedFrom, proposalLots',
          'save 9 after call 16 propose: pending, estimateSent, observations',
          'save 10 after call 17 read_batch: nothing',
          'save 11 after call 17 read_batch: pending',
          'save 12 after call 23 propose: identityPublished, proposalLots',
          'save 13 after call 23 propose: pending',
        ],
        differences: [
          'after call 2 record_observation: +record photo1#LED 0603 red',
          'after call 3 record_observation: +refused record_observation',
          'after call 5 record_observation: +record photo2#LED 0603 red',
          'after call 8 propose_lot: +lot L2 +2 estimate 5, +identity L2, +estimate L2 5, +identity L2, -identity L1, -estimate L1 5, -identity L1',
          'after call 12 propose: +identity L1',
          'after call 16 propose: +estimate L1 5',
          'after call 23 propose: +identity L1',
          'before save 1 after call 2 record_observation: +record photo1#LED 0603 red',
          'before save 2 after call 3 record_observation: +refused record_observation',
          'before save 4 after call 5 record_observation: +record photo2#LED 0603 red',
          'before save 5 after call 8 propose_lot: +lot L2 +2 estimate 5, +identity L2, +estimate L2 5, +identity L2, -identity L1, -estimate L1 5, -identity L1',
          'before save 8 after call 12 propose: +identity L1',
          'before save 9 after call 16 propose: +estimate L1 5',
          'before save 12 after call 23 propose: +identity L1',
        ],
      },
      // Review removes a photo and undoes it before the next turn. A `/6` revision notice names no
      // change, so every lot with an identity is checked again.
      [
        (batch) => batch.removeEvidence(REFERENCE[1].evidenceId),
        (batch) => batch.restoreEvidence(REFERENCE[1].evidenceId),
      ],
    )
    assert.deepEqual(writes, ['identity L1'])
    assert.strictEqual((saved.identityPublished as string[])[0].split('@').length, 4)
  })

  /** Two `/6` identity keys for one lot, as 4c0ca4e3's lead left them; see the fixture's `about`. */
  const twoKeysScenario = async (): Promise<Scenario> => {
    const fixture = JSON.parse(
      await readFile(
        new URL('../../../tests/fixtures/synthetic-lead-4c0ca4e3-two-keys.json', import.meta.url),
        'utf8',
      ),
    ) as { checkpoint: Checkpoint; batch: BatchSnapshot }
    return { mode: 6, from: fixture, steps: ['turn'] }
  }

  test("an earlier release's two identity keys for a lot are read by the last, and only its estimate is sent", async () => {
    const scenario = await twoKeysScenario()
    const { checkpoint, batch: captured } = scenario.from!
    assert.strictEqual((checkpoint.identityPublished as string[]).length, 2)
    const { batch, final } = await runScenario(scenario)
    assert.deepEqual(batch.writes.slice(captured.writes.length), ['estimate L1 5'])
    assertSettled(final, 'upgraded', false)
    // As on the base: the last key is the identity stated, so the estimate is sent under it, and
    // the earlier key stays until the lot's identity is stated again.
    const [, last] = checkpoint.identityPublished as string[]
    assert.deepEqual(final.identityPublished, checkpoint.identityPublished)
    assert.strictEqual(
      (final.estimateSent as Record<string, { key: string }>)[last.split('@')[0]].key,
      last,
    )
  })

  test("an earlier release's two identity keys, stopped at any call or save, upgrade whole", async () => {
    await sweep(await twoKeysScenario(), {
      end: (saved, at) => assertSettled(saved, at, false),
      timing: [
        'save 0 after call 0 read_batch: revision, observations, itemFromNote, estimateSent, selectedFrom, proposalLots',
        'save 1 after call 0 read_batch: nothing',
        'save 2 after call 0 read_batch: nothing',
        'save 3 after call 6 propose: pending, estimateSent, observations',
      ],
      differences: [
        'after call 6 propose: +estimate L1 5',
        'before save 3 after call 6 propose: +estimate L1 5',
      ],
    })
    // Only a stop between the estimate and its save sends it again.
  })
})
