import type { PoolClient } from 'pg'
import { companyPartChoices, lotTargets } from '#/capture/existing-part-choices.service.ts'
import { confirmationTimes, latestFillConfirmations } from '#/capture/reads.service.ts'
import { allAnswered } from '#/db/database.ts'
import { linesNeeding } from '#/execution/effects/needing-lines.ts'
import { everyStep } from '#/execution/effects/state-rules.ts'
import { currentImageSelections } from '#/media/image-selections/image-selections.service.ts'
import { chosenPartFiles } from '#/media/reads.service.ts'
import { plannedWrite, sameRecord, type Planned, type RecordRef, type Want } from './same-change.ts'

/**
 * What a lot says of a step: it asked for it and still does, it never said, or it chose something
 * else or cleared it.
 */
export type Standing = 'wants' | 'unsaid' | 'declines'

/** What the lots of a batch have chosen for their Parts, as it is now. */
export interface Choices {
  targets: ReadonlyMap<string, string>
  /** When each value and company part was last confirmed or cleared (`confirmationTimes`). */
  times: ReadonlyMap<string, Date>
  /** By `lot:part:template`; null once cleared. */
  values: ReadonlyMap<string, string | null>
  companies: Awaited<ReturnType<typeof companyPartChoices>>
  /** The Part image each lot chose, null for none. A lot that chose no images isn't there. */
  images: ReadonlyMap<string, string | null>
  /** The file each Part has as its attachment, null for none. One never asked isn't there. */
  files: ReadonlyMap<string, string | null>
}

export async function readChoices(
  client: PoolClient,
  batchId: string,
  lotIds: string[],
): Promise<Choices> {
  const [targets, times, latest, images, files] = await allAnswered([
    lotTargets(client, batchId, lotIds),
    confirmationTimes(client, batchId, lotIds),
    latestFillConfirmations(client, batchId, lotIds),
    currentImageSelections(client, batchId),
    chosenPartFiles(client, batchId),
  ])
  // A proposal gone stale was neither cleared nor replaced, so its value is still wanted.
  const values = new Map(
    latest.rows.map((row) => [`${row.lot_id}:${row.part_pk}:${row.template_pk}`, row.value]),
  )
  const chosen = images.map(({ lotId, images: all }) => {
    const image = all.find(({ role }) => role === 'part_image')
    return [lotId, image?.derivationId ?? null] as const
  })
  return {
    targets,
    times,
    values,
    companies: await companyPartChoices(client, batchId, targets),
    images: new Map(chosen),
    files,
  }
}

/** What a lot says of the value, company part or file a step was for. */
function standingOf(want: Want, lotId: string, choices: Choices): Standing {
  switch (want.by) {
    case 'lots':
      return 'wants'
    case 'value':
      return valueStanding(want, lotId, choices)
    case 'company':
      return companyStanding(want, lotId, choices)
    case 'image':
      return fileStanding(choices.images.get(lotId), want.versionId)
    case 'datasheet':
      return fileStanding(choices.files.get(want.partSubjectId), want.versionId)
  }
}

function valueStanding(
  { part, template, value }: Extract<Want, { by: 'value' }>,
  lotId: string,
  { targets, values }: Choices,
): Standing {
  const chosen = values.get(`${lotId}:${part}:${template}`)
  if (chosen === undefined) {
    return 'unsaid'
  }
  return chosen === value && usesPart(targets, lotId, part) ? 'wants' : 'declines'
}

function companyStanding(
  { part, role, company, number }: Extract<Want, { by: 'company' }>,
  lotId: string,
  { targets, times, companies }: Choices,
): Standing {
  if (!times.has(`${lotId}:${part}:${role}`)) {
    return 'unsaid'
  }
  if (!targets.has(lotId)) {
    // What a lot with no Part chose isn't read, so it can't be shown to have changed.
    return 'wants'
  }
  const isChosen = companies.some(
    (item) =>
      item.lotId === lotId &&
      item.partPk === part &&
      item.role === role &&
      item.choice.number === number &&
      sameRecord(company, chosenCompany(item.choice.company)),
  )
  return isChosen ? 'wants' : 'declines'
}

/** A lot with no Part for now may go back to this one. */
function usesPart(targets: Choices['targets'], lotId: string, part: string) {
  return (targets.get(lotId) ?? part) === part
}

type ChosenCompany = Choices['companies'][number]['choice']['company']

const chosenCompany = (company: ChosenCompany): RecordRef =>
  'draft_id' in company ? { pk: null, draft: company.draft_id } : { pk: company.pk, draft: null }

function fileStanding(chosen: string | null | undefined, versionId: string): Standing {
  if (chosen === undefined) {
    return 'unsaid'
  }
  return chosen === versionId ? 'wants' : 'declines'
}

/** Steps that only make a record others need, so a lot wants one for what it is needed by. */
const FOR_OTHERS: ReadonlySet<string> = new Set([
  'create_location',
  'create_company',
  'create_manufacturer',
  'create_category',
  'create_template',
  'create_category_link',
])

/** Each lot a step was planned for, with what that lot would have asked for. */
function plannedFor(planned: Planned, operationKey: string): { lotId: string; want: Want }[] {
  const { plan } = planned
  const step = plan.effects.find((item) => item.operationKey === operationKey)
  const needed = linesNeeding(plan, operationKey)
  if (step && FOR_OTHERS.has(step.kind)) {
    // The batch's own supplier goes with every line, whatever needs it.
    const needing = everyStep(plan).filter(({ needs }) => needs.includes(operationKey))
    const found = needing.flatMap(({ key }) => plannedFor(planned, key))
    const lots = new Set(found.map(({ lotId }) => lotId))
    const others = needed.filter((line) => !lots.has(line.operationKey))
    return needing.length && !others.length ? found : [...found, ...others.map(asLot)]
  }
  const want = step && plannedWrite(planned, step)?.want
  return needed.map((line) => ({ ...asLot(line), want: want ?? { by: 'lots' } }))
}

const asLot = ({ operationKey }: { operationKey: string }) => ({
  lotId: operationKey,
  want: { by: 'lots' } as Want,
})

/** A lot that still wants a step, or that was split or merged from one that did. */
export interface Wanting {
  lotId: string
  want: Want
  standing: Exclude<Standing, 'declines'>
}

/** The lots a lot is now: itself, or the last ones it was split or merged into. */
function lotsNow(lotId: string, successors: ReadonlyMap<string, readonly string[]>): string[] {
  return successors.get(lotId)?.flatMap((next) => lotsNow(next, successors)) ?? [lotId]
}

/**
 * Which lots still want a step, or null when nothing says who asked for it. A lot of the round that
 * never said didn't ask. One made from a lot that did is still to say, so it counts.
 */
export function wantedBy(
  planned: Planned,
  operationKey: string,
  choices: Choices,
  successors: ReadonlyMap<string, readonly string[]>,
): Wanting[] | null {
  const said = plannedFor(planned, operationKey).map((item) => ({
    ...item,
    standing: standingOf(item.want, item.lotId, choices),
  }))
  if (said.every(({ standing }) => standing === 'unsaid')) {
    return null
  }
  return said.flatMap(({ lotId, want, standing }): Wanting[] => {
    if (standing !== 'wants') {
      return []
    }
    if (!successors.has(lotId)) {
      return [{ lotId, want, standing }]
    }
    return lotsNow(lotId, successors).flatMap((next) => {
      const now = standingOf(want, next, choices)
      return now === 'declines' ? [] : [{ lotId: next, want, standing: now }]
    })
  })
}

/** The lots a round's step was planned for, and those they went into since. */
export function everyLotOf(
  { plan }: Planned,
  operationKey: string,
  successors: ReadonlyMap<string, readonly string[]>,
) {
  const lots = linesNeeding(plan, operationKey).flatMap(({ operationKey: id }) => [
    id,
    ...lotsNow(id, successors),
  ])
  return [...new Set(lots)]
}

/** Whether a lot said so since `approvedAt`, so a round approved then doesn't answer for it. */
export function saidSince({ lotId, want }: Wanting, { times }: Choices, approvedAt: Date) {
  if (want.by !== 'value' && want.by !== 'company') {
    return false
  }
  const field = want.by === 'value' ? want.template : want.role
  const at = times.get(`${lotId}:${want.part}:${field}`)
  return at !== undefined && at > approvedAt
}
