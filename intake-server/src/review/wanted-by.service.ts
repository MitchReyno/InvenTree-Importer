import type { PoolClient } from 'pg'
import type { CompanyPartChoiceDto } from '@invimport/contracts'
import { lastCompanyPartChoices, partsInUse } from '#/capture/existing-part-choices.service.ts'
import { confirmationTimes, latestFillConfirmations, lotParts } from '#/capture/reads.service.ts'
import { allAnswered } from '#/db/database.ts'
import { isBatchSupplier, linesNeeding } from '#/execution/effects/needing-lines.ts'
import { everyStep } from '#/execution/effects/state-rules.ts'
import { currentImageSelections } from '#/media/image-selections/image-selections.service.ts'
import { chosenFiles } from '#/media/reads.service.ts'
import {
  plannedWrite,
  sameRecord,
  type MadeDrafts,
  type Planned,
  type RecordRef,
  type Want,
} from './same-change.ts'

/**
 * What a lot says of a step: it asked for it and still does, it never said, or it chose something
 * else or cleared it.
 */
export type Standing = 'wants' | 'unsaid' | 'declines'

/** What the lots of a batch have chosen for their Parts, as it is now. */
export interface Choices {
  /** The Part each lot uses, null for a new one. A lot with none for now isn't there. */
  parts: ReadonlyMap<string, string | null>
  /** When each value and company part was last confirmed or cleared (`confirmationTimes`). */
  times: ReadonlyMap<string, Date>
  /** By `lot:part:template`; null once cleared. */
  values: ReadonlyMap<string, string | null>
  /** By `lot:part:role`; null once cleared. */
  companies: ReadonlyMap<string, CompanyPartChoiceDto | null>
  /** The Part image each lot chose, null for none. A lot that chose no images isn't there. */
  images: ReadonlyMap<string, string | null>
  /** The stock images each lot chose. A lot that chose no images isn't there. */
  stockImages: ReadonlyMap<string, readonly string[]>
  /** The batch's Part each lot is of. Several can be of one Part in InvenTree. */
  subjects: ReadonlyMap<string, string | null>
  /** The digest of the file each of those and each lot has, null for none. One never asked isn't there. */
  files: ReadonlyMap<string, string | null>
}

export async function readChoices(
  client: PoolClient,
  batchId: string,
  lotIds: string[],
): Promise<Choices> {
  const [parts, times, latest, companies, images, subjects, files] = await allAnswered([
    partsInUse(client, batchId, lotIds),
    confirmationTimes(client, batchId, lotIds),
    latestFillConfirmations(client, batchId, lotIds),
    lastCompanyPartChoices(client, batchId, lotIds),
    currentImageSelections(client, batchId),
    lotParts(client, batchId, lotIds),
    chosenFiles(client, batchId),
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
    parts,
    times,
    values,
    companies: new Map(
      companies.map((item) => [`${item.lotId}:${item.partPk}:${item.role}`, item.choice]),
    ),
    images: new Map(chosen),
    stockImages: new Map(
      images.map(({ lotId, images: all }) => [
        lotId,
        all.filter(({ role }) => role === 'stock_image').map(({ derivationId }) => derivationId),
      ]),
    ),
    subjects: new Map(subjects.rows.map((row) => [row.id, row.part_subject_id])),
    files,
  }
}

/** What a lot says of the value, company part or file a step was for. */
function standingOf(want: Want, lotId: string, choices: Choices, made: MadeDrafts): Standing {
  switch (want.by) {
    case 'lots':
      return 'wants'
    case 'value': {
      const chosen = choices.values.get(`${lotId}:${want.part}:${want.template}`)
      return ofPart(want.part, lotId, choices, chosen, (value) => value === want.value)
    }
    case 'company': {
      const chosen = choices.companies.get(`${lotId}:${want.part}:${want.role}`)
      return ofPart(
        want.part,
        lotId,
        choices,
        chosen,
        ({ company, number }) =>
          number === want.number && sameRecord(want.company, chosenCompany(company, made)),
      )
    }
    case 'image':
      return fileStanding(choices.images.get(lotId), want.versionId)
    case 'stock_image': {
      const chosen = choices.stockImages.get(lotId)
      return chosen
        ? fileStanding(chosen.find((id) => id === want.versionId) ?? null, want.versionId)
        : 'unsaid'
    }
    case 'file':
      return fileStanding(chosenFile(want.partSubjectId, lotId, choices), want.digest)
    case 'all': {
      const all = want.wants.map((one) => standingOf(one, lotId, choices, made))
      if (all.includes('declines')) {
        return 'declines'
      }
      return all.includes('wants') ? 'wants' : 'unsaid'
    }
  }
}

/**
 * What a lot says of something on an existing Part, from the last it chose there. On another Part,
 * new or not, it wants none of it. With no Part for now it may come back, so its choice stands.
 */
function ofPart<T>(
  part: string,
  lotId: string,
  { parts }: Choices,
  chosen: T | null | undefined,
  isWanted: (chosen: T) => boolean,
): Standing {
  if (parts.has(lotId) && parts.get(lotId) !== part) {
    return 'declines'
  }
  if (chosen === undefined) {
    return 'unsaid'
  }
  return chosen !== null && isWanted(chosen) ? 'wants' : 'declines'
}

const chosenCompany = (company: CompanyPartChoiceDto['company'], made: MadeDrafts): RecordRef =>
  'draft_id' in company
    ? { pk: made.get(company.draft_id) ?? null, draft: company.draft_id }
    : { pk: company.pk, draft: null }

/** The lot's own file, or its Part's, which is the step's own Part while that one never had any. */
function chosenFile(partSubjectId: string | null, lotId: string, { files, subjects }: Choices) {
  if (partSubjectId === null) {
    return files.get(lotId)
  }
  const own = files.get(subjects.get(lotId) ?? partSubjectId)
  return own === undefined ? files.get(partSubjectId) : own
}

// TODO(#1842): a file chosen once its lot is added is never sent, and nothing asks for it.
function fileStanding(chosen: string | null | undefined, file: string): Standing {
  if (chosen === undefined) {
    return 'unsaid'
  }
  return chosen === file ? 'wants' : 'declines'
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
  if (step && isBatchSupplier(plan, step)) {
    return needed.map(asLot)
  }
  if (step && FOR_OTHERS.has(step.kind)) {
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
  /** `unsaid` for a lot that only inherits it, and so has no choice of its own to clear. */
  standing: Exclude<Standing, 'declines'>
}

type Successors = ReadonlyMap<string, readonly string[]>

/**
 * The lots that a lot is now, itself or the last ones it was split or merged into, which want this.
 * Each takes what the lot it came from wanted, unless it chose for itself before or since.
 */
function wantingNow(
  lotId: string,
  want: Want,
  standingFor: (lotId: string) => Standing,
  successors: Successors,
): Wanting[] {
  const found: Wanting[] = []
  // Lots split and merged again meet on many paths, so each is followed once for what it inherits.
  const seen = new Set<string>()

  const follow = (id: string, inherited: Standing) => {
    if (seen.has(`${id}:${inherited}`)) {
      return
    }
    seen.add(`${id}:${inherited}`)
    const own = standingFor(id)
    const standing = own === 'unsaid' ? inherited : own
    const next = successors.get(id)
    if (next) {
      next.forEach((lot) => follow(lot, standing))
    } else if (standing === 'wants') {
      found.push({ lotId: id, want, standing: own === 'wants' ? own : 'unsaid' })
    }
  }

  follow(lotId, 'unsaid')
  return found
}

/**
 * Which lots still want a step, or null when nothing says who asked for it. A lot of the round that
 * never said didn't ask.
 */
export function wantedBy(
  planned: Planned,
  operationKey: string,
  choices: Choices,
  successors: Successors,
): Wanting[] | null {
  const asked = plannedFor(planned, operationKey).map(({ lotId, want }) => {
    const standingFor = (lot: string) => standingOf(want, lot, choices, planned.made)

    return {
      isKnown: standingFor(lotId) !== 'unsaid',
      wanting: wantingNow(lotId, want, standingFor, successors),
    }
  })
  const wanting = asked.flatMap((item) => item.wanting)
  return wanting.length || asked.some(({ isKnown }) => isKnown) ? wanting : null
}

/** The lots a round's step was planned for, and every lot they went into since. */
export function everyLotOf(
  { plan }: Pick<Planned, 'plan'>,
  operationKey: string,
  successors: Successors,
) {
  // A set takes in what is added while it is read, so this follows each lot once.
  const lots = new Set(linesNeeding(plan, operationKey).map((line) => line.operationKey))
  for (const lot of lots) {
    successors.get(lot)?.forEach((next) => lots.add(next))
  }
  return [...lots]
}

/** Whether a lot said so since `approvedAt`, so a round approved then doesn't answer for it. */
export function saidSince(
  { lotId, want }: Pick<Wanting, 'lotId' | 'want'>,
  choices: Choices,
  approvedAt: Date,
): boolean {
  if (want.by === 'all') {
    return want.wants.some((one) => saidSince({ lotId, want: one }, choices, approvedAt))
  }
  if (want.by !== 'value' && want.by !== 'company') {
    return false
  }
  const field = want.by === 'value' ? want.template : want.role
  const at = choices.times.get(`${lotId}:${want.part}:${field}`)
  return at !== undefined && at > approvedAt
}
