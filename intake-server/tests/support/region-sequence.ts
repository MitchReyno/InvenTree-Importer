/**
 * Two operators moving and marking the regions of one batch while either deletes or restores one of
 * its photos, including between a choice and its save. The fake and PostgreSQL run the same steps.
 */
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { fc } from '@invimport/test-kit/sequence'
import {
  sameShownRegion,
  shownRegion,
  type CaptureEvidenceObservationDto,
  type ShownRegionDto,
} from '@invimport/contracts'
import { chosenOn } from './shown-regions.ts'

interface StoredRegion {
  id: string
  lot: string | null
  sameItemAs: string | null
}

export interface RegionWorld {
  lots: readonly [string, string]
  /** What the page reads. */
  read(): Promise<{ revision: string; evidence_observations: CaptureEvidenceObservationDto[] }>
  /** Every region as kept, those on the deleted photo included. */
  stored(): Promise<StoredRegion[]>
  /** Sends an edit made on that revision, and gives `saved` or the refusal's code. */
  send(change: Record<string, unknown>, revision: string): Promise<string>
  setPhoto(state: 'remove' | 'restore'): Promise<void>
}

type Step =
  | { do: 'read'; by: number }
  /** `fresh` chooses from a read made just before. */
  | {
      do: 'choose'
      by: number
      fresh: boolean
      kind: 'move' | 'mark' | 'clear'
      region: number
      other: number
      to: number
    }
  /** `replanned` sends the choice on the newest revision, as the page does after a conflict. */
  | { do: 'save'; by: number; replanned: boolean; race: boolean }
  | { do: 'photo' }

const by = fc.nat(1)
const index = fc.nat(4)

export const regionSteps = fc.array(
  fc.oneof(
    { weight: 2, arbitrary: fc.record({ do: fc.constant('read' as const), by }) },
    {
      weight: 4,
      arbitrary: fc.record({
        do: fc.constant('choose' as const),
        by,
        fresh: fc.boolean(),
        kind: fc.constantFrom('move' as const, 'mark' as const, 'mark' as const, 'clear' as const),
        region: index,
        other: index,
        to: fc.nat(2),
      }),
    },
    {
      weight: 4,
      arbitrary: fc.record({
        do: fc.constant('save' as const),
        by,
        replanned: fc.boolean(),
        race: fc.boolean(),
      }),
    },
    { weight: 2, arbitrary: fc.record({ do: fc.constant('photo' as const) }) },
  ),
  { minLength: 30, maxLength: 40 },
)

interface Client {
  read: Awaited<ReturnType<RegionWorld['read']>>
  chosen?: { change: Record<string, unknown>; revision: string }
}

const headOf = (region: StoredRegion) => region.sameItemAs ?? region.id
const places = (regions: StoredRegion[]) =>
  Object.fromEntries(regions.map((item) => [item.id, [item.lot, headOf(item)]]))

/** The region each of the five starts marked the same as, by position; its own when it is first. */
export const STARTING_GROUPS = [0, 0, 0, 3, 3]

/**
 * Puts every region in the first lot with the photo there: the first three as one item, and the last
 * two as another. Deleting the photo then hides one group's first region and the other's second.
 */
async function reset(world: RegionWorld) {
  await world.setPhoto('restore')
  const before = await world.stored()
  const ids = before.map((item) => item.id)
  const starts = before.map((_, n) => [world.lots[0], ids[STARTING_GROUPS[n]]])
  // An edit costs far more than a read, so none is sent where the last run changed nothing.
  if (isDeepStrictEqual(Object.values(places(before)), starts)) {
    return
  }
  const send = async (change: Record<string, unknown>) => {
    const now = await world.read()
    const outcome = await world.send(chosenOn(now.evidence_observations, change), now.revision)
    assert.equal(outcome, 'saved')
  }
  for (const { id: observation_id } of before.filter((item) => item.sameItemAs)) {
    await send({ kind: 'observation_same_item', observation_id, same_as: null })
  }
  for (const { id: observation_id } of before.filter((item) => item.lot !== world.lots[0])) {
    await send({ kind: 'observation_move', observation_id, lot_id: world.lots[0] })
  }
  for (const [n, first] of STARTING_GROUPS.entries()) {
    if (n !== first) {
      await send({ kind: 'observation_same_item', observation_id: ids[n], same_as: ids[first] })
    }
  }
}

/** Takes the client's choice from what it last read, as the page's pickers offer it. */
function choose(client: Client, step: Extract<Step, { do: 'choose' }>, world: RegionWorld) {
  const { evidence_observations: shown, revision } = client.read
  const region = shown[step.region % shown.length]
  const others = shown.filter((item) => item.id !== region.id && item.lot_id === region.lot_id)
  const other = others[step.other % others.length]
  const observation_id = region.id
  if (step.kind === 'move') {
    const lot_id = [...world.lots, null][step.to]
    const change = { kind: 'observation_move', observation_id, lot_id }
    return { change: chosenOn(shown, change), revision }
  }
  if (step.kind === 'mark' && (!other || !region.lot_id)) {
    return undefined
  }
  const same_as = step.kind === 'mark' ? other.id : null
  const change = { kind: 'observation_same_item', observation_id, same_as }
  return { change: chosenOn(shown, change), revision }
}

/** Runs the steps, checking after each that no mark changed or ended without being shown. */
export async function runRegionSequence(world: RegionWorld, steps: Step[]) {
  await reset(world)
  let removed = false
  const clients: Client[] = [{ read: await world.read() }, { read: await world.read() }]
  const counts = { saved: 0, region_changed: 0, revision_conflict: 0, hidden_moved: 0 }

  const togglePhoto = async () => {
    removed = !removed
    await world.setPhoto(removed ? 'remove' : 'restore')
  }

  const save = async (client: Client, step: Extract<Step, { do: 'save' }>) => {
    const { chosen } = client
    if (!chosen) {
      return
    }
    client.chosen = undefined
    const { change } = chosen
    const [before, readBefore] = [await world.stored(), await world.read()]
    const revision = step.replanned ? readBefore.revision : chosen.revision
    const [outcome] = await Promise.all([
      world.send(change, revision),
      step.race ? togglePhoto() : undefined,
    ])
    const after = await world.stored()
    counts[outcome as keyof typeof counts] += 1

    if (revision !== readBefore.revision) {
      assert.equal(outcome, 'revision_conflict')
      assert.deepEqual(places(after), places(before))
      return
    }

    // A refused save leaves the regions as they were, so a read now shows the raced photo's side too.
    const views = [readBefore.evidence_observations]
    if (step.race && outcome !== 'saved') {
      views.push((await world.read()).evidence_observations)
    }
    const asked = (view: CaptureEvidenceObservationDto[]) => {
      const matches = (id: unknown, was: unknown) => {
        const shown = shownRegion(view, String(id))
        return shown !== null && sameShownRegion(shown, was as ShownRegionDto)
      }
      return (
        matches(change.observation_id, change.shown) &&
        (!change.same_as || matches(change.same_as, change.same_as_shown))
      )
    }
    if (outcome !== 'saved') {
      assert.equal(outcome, 'region_changed')
      assert.ok(!views.every(asked), 'refused although it was as shown')
      assert.deepEqual(places(after), places(before), 'a refused edit changed something')
      return
    }
    if (!step.race) {
      assert.ok(asked(views[0]), 'saved although it was not as shown')
    }

    // Judged by what the operator saw: everything else that changed had to be out of sight, and to
    // stay with the region its group is shown under.
    const id = String(change.observation_id)
    const seen = new Set([change.shown, change.same_as_shown].flatMap((was) => groupOf(was)))
    const was = new Map(before.map((item) => [item.id, item]))
    const now = new Map(after.map((item) => [item.id, item]))
    const together = (one: string, two: string, at: Map<string, StoredRegion>) =>
      headOf(at.get(one)!) === headOf(at.get(two)!)
    for (const one of before) {
      if (one.id !== id && seen.has(one.id)) {
        assert.equal(now.get(one.id)!.lot, one.lot, 'a region that showed moved unasked')
      }
      for (const two of before) {
        const changed = together(one.id, two.id, was) !== together(one.id, two.id, now)
        const touches = [one.id, two.id].some(
          (item) => seen.has(item) || [...seen].some((v) => together(item, v, was)),
        )
        assert.ok(!changed || touches, 'a mark of a group not asked about changed')
      }
    }
    for (const group of [change.shown, change.same_as_shown].map(groupOf)) {
      const hidden = before.filter(
        (item) => !group.includes(item.id) && group.some((v) => together(v, item.id, was)),
      )
      for (const item of hidden) {
        const kept = group.some(
          (v) => together(v, item.id, now) && now.get(v)!.lot === now.get(item.id)!.lot,
        )
        assert.ok(kept, 'a hidden region was parted from every region its group showed')
        counts.hidden_moved += now.get(item.id)!.lot === item.lot ? 0 : 1
      }
    }
    if (change.kind === 'observation_move') {
      assert.equal(now.get(id)!.lot, change.lot_id)
    } else if (change.same_as) {
      assert.ok(together(id, String(change.same_as), now))
    } else if (!step.race) {
      const [view] = views
      const marked = view.some((item) => item.id === id && item.same_item_as)
      const others = groupOf(change.shown).filter((item) => item !== id)
      assert.ok(others.every((item) => together(item, id, now) !== marked))
    }
  }

  for (const step of steps) {
    if (step.do === 'read') {
      clients[step.by].read = await world.read()
    } else if (step.do === 'choose') {
      if (step.fresh) {
        clients[step.by].read = await world.read()
      }
      clients[step.by].chosen = choose(clients[step.by], step, world)
    } else if (step.do === 'save') {
      await save(clients[step.by], step)
    } else {
      const before = await world.stored()
      await togglePhoto()
      assert.deepEqual(await world.stored(), before, 'a photo changed what is kept')
    }
    const stored = await world.stored()
    checkMarks(stored)
    checkShown(stored, (await world.read()).evidence_observations)
  }
  return counts
}

const groupOf = (shown: unknown) => (shown as ShownRegionDto | null)?.group ?? []

/** Marks are flat, and each holds only while both regions are in one lot, or both in none. */
function checkMarks(regions: StoredRegion[]) {
  const all = new Map(regions.map((item) => [item.id, item]))
  for (const item of regions.filter((region) => region.sameItemAs)) {
    const first = all.get(item.sameItemAs!)!
    assert.equal(first.sameItemAs, null, 'a mark names a marked region')
    assert.equal(first.lot, item.lot, 'a mark crosses lots')
  }
}

/** What shows is grouped as it is kept, whichever of a group are on the deleted photo. */
function checkShown(regions: StoredRegion[], shown: CaptureEvidenceObservationDto[]) {
  const kept = new Map(regions.map((item) => [item.id, headOf(item)]))
  for (const { id } of shown) {
    const group = shown.filter((item) => kept.get(item.id) === kept.get(id))
    assert.deepEqual(shownRegion(shown, id)!.group, group.map((item) => item.id).sort())
  }
}
