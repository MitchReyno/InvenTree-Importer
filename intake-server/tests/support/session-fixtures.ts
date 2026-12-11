import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'

/**
 * Frontend fixtures captured from this server's real reads. A PG test builds each state through the
 * runner and the real routes, then checks every captured read against the stored file; set
 * `UPDATE_SESSION_FIXTURES=1` to write the files instead (see the change's notes).
 */
const FIXTURES = new URL('../../../frontend/src/test/fixtures/sessions/', import.meta.url)

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

/** Fields whose values are times or digests a run makes afresh; only these are normalized. */
const TIME_FIELD = /(?:_at|^at|_since|_time)$/
const DIGEST_FIELD = /sha256|digest/

/** Arrays whose order the server sets from what a test can't pin (random IDs); compared as sets. */
const UNORDERED = new Set([
  'jobs',
  'sessions',
  'work',
  'proposals',
  'questions',
  'batch_steps',
  'groups',
  'members',
])

type Captured = {
  ids: Record<string, string>
  batch?: { lots: { id: string; label: string }[] }
  processing: {
    jobs: { id: string; stage: string; subject_id: string | null; attempt_id: string }[]
  }
}

/**
 * Stable names for the IDs a capture's surfaces refer to, from the capture itself: the batch, each
 * lot by its label, each job by its stage and lot, and each attempt by its stage and lots. So a
 * reference to the wrong lot, or to an ID nothing names, can't compare equal.
 */
function namedIds(captured: Captured) {
  const names = new Map<string, string>([[captured.ids.batch, 'batch']])
  const labels = new Map((captured.batch?.lots ?? []).map((lot) => [lot.id, lot.label]))
  for (const [id, label] of labels) {
    names.set(id, `lot:${label}`)
  }
  const lotsOf = new Map<string, string[]>()
  for (const job of captured.processing.jobs) {
    const lot = job.subject_id === null ? 'batch' : (labels.get(job.subject_id) ?? job.subject_id)
    names.set(job.id, `job:${job.stage}:${lot}`)
    lotsOf.set(job.attempt_id, [...(lotsOf.get(job.attempt_id) ?? []), `${job.stage}:${lot}`])
  }
  for (const [attempt, lots] of lotsOf) {
    names.set(attempt, `attempt:${[...lots].sort().join('+')}`)
  }
  return names
}

/**
 * Each array of objects with its time fields replaced by their dense rank among that array's
 * values of the same field (equal instants share a rank), so the order and ties that matter (a
 * group's members' join times, attempts' queue times, questions' ask times) must agree; any other
 * time becomes one token, since when a run's unrelated events land isn't stable.
 */
function rankTimes(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value.map(rankTimes)
    const fields = new Set(
      items.flatMap((item) =>
        item !== null && typeof item === 'object' && !Array.isArray(item)
          ? Object.keys(item).filter((field) => TIME_FIELD.test(field))
          : [],
      ),
    )
    for (const field of fields) {
      const instants = [
        ...new Set(
          items.flatMap((item) => {
            const time = (item as Record<string, unknown>)?.[field]
            return typeof time === 'string' ? [Date.parse(time)] : []
          }),
        ),
      ].sort((left, right) => left - right)
      for (const item of items) {
        const record = item as Record<string, unknown>
        if (record && typeof record[field] === 'string') {
          record[field] = `rank:${instants.indexOf(Date.parse(record[field] as string))}`
        }
      }
    }
    return items
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, rankTimes(item)]))
}

/**
 * The capture with its named IDs replaced, each time not already ranked (`rankTimes`) replaced by
 * one token, and each digest by a token.
 */
function named(value: unknown, names: ReadonlyMap<string, string>, key = ''): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => named(item, names, key))
  }
  if (typeof value === 'string') {
    if (TIME_FIELD.test(key) && !value.startsWith('rank:')) {
      return 'TIME'
    }
    if (DIGEST_FIELD.test(key)) {
      return 'DIGEST'
    }
    return value.replace(UUID, (id) => names.get(id) ?? id)
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([field, item]) => [field, named(item, names, field)]),
  )
}

const byJson = (left: unknown, right: unknown) =>
  JSON.stringify(left).replace(UUID, 'ID').localeCompare(JSON.stringify(right).replace(UUID, 'ID'))

const isGroupLot = (item: unknown) =>
  item !== null &&
  typeof item === 'object' &&
  'membership' in item &&
  'lot_id' in item &&
  'job_id' in item

/**
 * Every view of a group in one capture lists its lots in the same order: the Processing read's
 * session, the list's row and the history's attempt all come from the group's members.
 */
export function groupLotOrders(captured: unknown) {
  const orders: string[][] = []
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      if (value.length > 0 && value.every(isGroupLot)) {
        orders.push(value.map((lot) => (lot as { job_id: string }).job_id))
      }
      value.forEach(visit)
    } else if (value !== null && typeof value === 'object') {
      Object.values(value).forEach(visit)
    }
  }
  visit(captured)
  return orders
}

/**
 * What a drift check compares: the named capture, with arrays the server orders by a random ID
 * sorted, every other array in the server's order, and each remaining ID a token in order of first
 * appearance, the same token everywhere it appears.
 */
export function fixtureShape(captured: unknown) {
  const sorted = (value: unknown, key = ''): unknown => {
    if (Array.isArray(value)) {
      const items = value.map((item) => sorted(item, key))
      if (key === 'lots' && items.length > 1 && isGroupLot(items[0])) {
        // A group's lots: its anchor first, as the server lists them (and the test pins it), then
        // the rest in the order they joined. Lots a claim took together joined at one time and
        // tie on random job IDs, so after the anchor they compare as a set.
        return [items[0], ...items.slice(1).sort(byJson)]
      }
      return UNORDERED.has(key) || key === 'lots' ? items.sort(byJson) : items
    }
    if (value === null || typeof value !== 'object') {
      return value
    }
    return Object.fromEntries(
      Object.entries(value).map(([field, item]) => [field, sorted(item, field)]),
    )
  }
  const tokens = new Map<string, string>()
  return JSON.parse(
    JSON.stringify(sorted(named(rankTimes(captured), namedIds(captured as Captured)))).replace(
      UUID,
      (id) => {
        if (!tokens.has(id)) {
          tokens.set(id, `id:${tokens.size + 1}`)
        }
        return tokens.get(id)!
      },
    ),
  )
}

/**
 * A capture as it is stored: each ID and digest becomes the next stable one in order of appearance,
 * the same everywhere, and each time keeps its order.
 */
export function stableFixture(value: unknown): unknown {
  // IDs map in their own sorted order, so any order the server sets by ID (tied group peers, by
  // job ID) holds for the stable IDs too.
  const ids = new Map(
    [...new Set(JSON.stringify(value).match(UUID) ?? [])]
      .sort()
      .map((id, index) => [
        id,
        `00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, '0')}`,
      ]),
  )
  const digests = new Map<string, string>()
  const times: string[] = []
  const collect = (item: unknown, key = '') => {
    if (Array.isArray(item)) {
      item.forEach((entry) => collect(entry, key))
    } else if (typeof item === 'string' && TIME_FIELD.test(key)) {
      times.push(item)
    } else if (item !== null && typeof item === 'object') {
      Object.entries(item).forEach(([field, entry]) => collect(entry, field))
    }
  }
  collect(value)
  const order = [...new Set(times)].sort()
  const base = Date.parse('2026-12-01T09:00:00.000Z')
  const rewrite = (item: unknown, key = ''): unknown => {
    if (Array.isArray(item)) {
      return item.map((entry) => rewrite(entry, key))
    }
    if (typeof item === 'string') {
      if (TIME_FIELD.test(key) && order.includes(item)) {
        return new Date(base + order.indexOf(item) * 1000).toISOString()
      }
      if (DIGEST_FIELD.test(key) && /^[0-9a-f]{64}$/.test(item)) {
        if (!digests.has(item)) {
          digests.set(item, (digests.size + 1).toString(16).padStart(64, '0'))
        }
        return digests.get(item)!
      }
      return item.replace(UUID, (id) => ids.get(id)!)
    }
    if (item === null || typeof item !== 'object') {
      return item
    }
    return Object.fromEntries(
      Object.entries(item).map(([field, entry]) => [field, rewrite(entry, field)]),
    )
  }
  return rewrite(value)
}

type GroupKeys = {
  attempt: string
  anchor: string
  members: { job_id: string; joined_at: string }[]
}

/**
 * A group's members in the server's order, worked out from their sort keys (`group-members.ts`):
 * the anchor first, then by join time, then by job ID. Never read from an ordered list the capture
 * stores, so a fixture whose lists drift together still can't pass.
 */
export function serverMemberOrder(group: GroupKeys) {
  return [...group.members]
    .sort(
      (left, right) =>
        Number(right.job_id === group.anchor) - Number(left.job_id === group.anchor) ||
        Date.parse(left.joined_at) - Date.parse(right.joined_at) ||
        (left.job_id < right.job_id ? -1 : left.job_id > right.job_id ? 1 : 0),
    )
    .map((member) => member.job_id)
}

/**
 * Fails unless every view of a group lists its lots in the server's order, as worked out from the
 * group's recorded sort keys (`groups`: anchor, join times, job IDs).
 */
export function sameGroupOrder(captured: unknown, name: string) {
  const groups = (captured as { groups?: GroupKeys[] }).groups
  if (!groups) {
    return
  }
  for (const order of groupLotOrders(captured)) {
    const group: GroupKeys | undefined = groups.find(
      (entry) =>
        entry.members
          .map((member) => member.job_id)
          .sort()
          .join(',') === [...order].sort().join(','),
    )
    assert.ok(group, `${name}.json: a view lists lots no group has`)
    assert.deepEqual(
      order,
      serverMemberOrder(group),
      `${name}.json: a view lists the group's lots in another order`,
    )
  }
}

/** The stored fixture's file. */
export const sessionFixtureFile = (name: string) => new URL(`${name}.json`, FIXTURES)

/** Writes the captured fixture, or checks the stored one still matches what the server produces. */
export async function checkSessionFixture(name: string, captured: unknown) {
  const stable = stableFixture(captured)
  sameGroupOrder(stable, name)
  if (process.env.UPDATE_SESSION_FIXTURES === '1') {
    await writeFile(sessionFixtureFile(name), `${JSON.stringify(stable, null, 2)}\n`)
    return
  }
  const stored: unknown = JSON.parse(await readFile(sessionFixtureFile(name), 'utf8'))
  sameGroupOrder(stored, name)
  assert.deepEqual(
    fixtureShape(stored),
    fixtureShape(stable),
    `${name}.json has drifted from what the server produces; regenerate it with UPDATE_SESSION_FIXTURES=1`,
  )
}
