import type { PoolClient } from 'pg'
import type { CompanyPartChoiceDto } from '@invimport/contracts'
import { lastCompanyPartChoices, partsInUse } from '#/capture/existing-part-choices.service.ts'
import { confirmationTimes, latestFillConfirmations, lotParts } from '#/capture/reads.service.ts'
import { allAnswered } from '#/db/database.ts'
import { isBatchSupplier, linesNeeding } from '#/execution/effects/needing-lines.ts'
import { everyStep } from '#/execution/effects/state-rules.ts'
import { currentImageSelections } from '#/media/image-selections/image-selections.service.ts'
import { chosenFiles, type ChosenFile } from '#/media/reads.service.ts'
import {
  plannedWrite,
  sameRecord,
  type MadeDrafts,
  type Planned,
  type PlannedWrite,
  type RecordRef,
  type OneWant,
  type StepKind,
  type Want,
} from './same-change.ts'

/**
 * What a lot says of a step: it asked for it and still does, it never said, or it chose something
 * else or cleared it.
 */
export type Standing = 'wants' | 'unsaid' | 'declines'

/** The images a lot chose: its Part's by version, and its stock photos' bytes, null until made. */
export interface ChosenImages {
  part: string | null
  stock: (string | null)[]
}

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
  /** The images each lot chose. A lot that never chose any isn't there. */
  images: ReadonlyMap<string, ChosenImages>
  /** The batch's Part each lot is of. Several can be of one Part in InvenTree. */
  subjects: ReadonlyMap<string, string | null>
  /** The file each of those and each lot has, null for none. One never asked isn't there. */
  files: ReadonlyMap<string, ChosenFile | null>
}

export async function readChoices(
  client: PoolClient,
  batchId: string,
  lotIds: string[],
): Promise<Choices> {
  const [parts, times, latest, companies, selections, subjects, files] = await allAnswered([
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
  return {
    parts,
    times,
    values,
    companies: new Map(
      companies.map((item) => [`${item.lotId}:${item.partPk}:${item.role}`, item.choice]),
    ),
    images: new Map(
      selections.map(({ lotId, images }) => [
        lotId,
        {
          part: images.find(({ role }) => role === 'part_image')?.derivationId ?? null,
          stock: images.filter(({ role }) => role === 'stock_image').map(({ digest }) => digest),
        },
      ]),
    ),
    subjects: new Map(subjects.rows.map((row) => [row.id, row.part_subject_id])),
    files,
  }
}

/** What a lot says of the value, company part or file a step was for. */
function standingOf(want: OneWant, lotId: string, choices: Choices, made: MadeDrafts): Standing {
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
    case 'maker': {
      const chosen = choices.companies.get(`${lotId}:${want.part}:manufacturer`)
      return ofPart(want.part, lotId, choices, chosen, () => true)
    }
    case 'no_maker':
      return choices.companies.get(`${lotId}:${want.part}:manufacturer`) ? 'declines' : 'wants'
    case 'image': {
      const chosen = choices.images.get(lotId)
      return chosenStanding(chosen && chosen.part === want.versionId)
    }
    case 'photo': {
      const chosen = choices.images.get(lotId)
      // A crop that isn't made yet may be this one.
      return chosenStanding(
        chosen?.stock.some((digest) => digest === null || digest === want.digest),
      )
    }
    case 'file': {
      const answers = filesFor(want, lotId, choices).filter((file) => file !== undefined)
      const isChosen = answers.some((file) => bringsFile(want, file))
      return chosenStanding(answers.length ? isChosen : undefined)
    }
    case 'field': {
      // On a Part of its own the lot has the field planned there. With none for now it may come back.
      const isElsewhere =
        want.part === null || (choices.parts.has(lotId) && choices.parts.get(lotId) !== want.part)
      return isElsewhere ? 'wants' : standingOf(want.there, lotId, choices, made)
    }
  }
}

/**
 * Whether the lot's next round would send a step that goes on a Part, as preparation reads what it
 * chose. That is not whether it wants the step: a lot still wants a file it was to send to a Part
 * it has left, or while it has none. Null where the lot can still get the new Part the step was of,
 * or the step is on no Part: what it chose doesn't decide those.
 */
export function wouldSend(
  { on: [part], want, sentFor, onceMade }: PlannedWrite,
  lotId: string,
  choices: Choices,
  made: MadeDrafts,
) {
  const inUse = choices.parts.get(lotId)
  if (!part) {
    return null
  }
  if (inUse === undefined) {
    // Nothing goes to a Part InvenTree has for a lot without one. It may still get a new one.
    return part.draft === null ? false : null
  }
  if (inUse === null) {
    const subject = choices.subjects.get(lotId)
    const isOfThis =
      subject && (subject === part.draft || (part.pk !== null && made.get(subject) === part.pk))
    return isOfThis ? null : false
  }
  if (inUse !== part.pk) {
    return false
  }
  // TODO(#1874): a round may not send what `isSettledByChoices` leaves open, and this says it would.
  return eachOf(onceMade?.want ?? sentFor ?? want).every((one) =>
    one.by === 'file'
      ? isFileSent(one, lotId, choices)
      : standingOf(one, lotId, choices, made) === 'wants',
  )
}

/**
 * Whether what a lot chose settles by itself that its round sends a step. It doesn't for an empty
 * parameter, which Match's answer decides too, or for a manufacturer part InvenTree has, which the
 * plan has only the number of.
 */
function isSettledByChoices(kind: StepKind, { want, sentFor }: PlannedWrite) {
  const isFill = kind === 'parameter' || kind === 'parameter_fill'
  return !isFill && eachOf(sentFor ?? want).every(({ by }) => by !== 'maker')
}

/**
 * Whether what a lot chose shows by itself that its round would send a step, or one that needs the
 * record it makes. Nothing shows it for a new Part, its fields, or a lot's own stock.
 */
export function surelySends(
  planned: Planned,
  operationKey: string,
  lotId: string,
  choices: Choices,
): boolean {
  const step = planned.plan.effects.find((item) => item.operationKey === operationKey)
  const write = step && plannedWrite(planned, step)
  if (!write) {
    return false
  }
  if (FOR_OTHERS.has(step.kind)) {
    return everyStep(planned.plan).some(
      ({ key, needs }) => needs.includes(operationKey) && surelySends(planned, key, lotId, choices),
    )
  }
  const sends = wouldSend(write, lotId, choices, planned.made)
  return sends === true && isSettledByChoices(step.kind, write)
}

/** Preparation reads the file of the lot's own Part in the batch, and of no other. */
function isFileSent(want: FileWant, lotId: string, { files, subjects }: Choices) {
  const subject = want.partSubjectId === null ? lotId : subjects.get(lotId)
  return Boolean(subject) && bringsFile(want, files.get(subject!))
}

function bringsFile({ digest, sentAs }: FileWant, file: ChosenFile | null | undefined) {
  // TODO(#1859): a picture cropped from a document doesn't bring it, and still counts here.
  return (
    (sentAs !== 'brought' && file?.digest === digest) ||
    (sentAs !== 'chosen' && file?.cutFrom === digest)
  )
}

// TODO(#1842): a file chosen once its lot is added is never sent, and nothing asks for it.
function chosenStanding(isChosen: boolean | undefined): Standing {
  if (isChosen === undefined) {
    return 'unsaid'
  }
  return isChosen ? 'wants' : 'declines'
}

type FileWant = Extract<OneWant, { by: 'file' }>

const eachOf = (want: Want): OneWant[] => ('wants' in want ? want.wants : [want])

/** What a lot a step was planned for says by that alone: the new Part it was of was to have it. */
const fromPlan = (want: Want): Standing[] =>
  eachOf(want).map(({ by }) => (by === 'field' ? 'wants' : 'unsaid'))

/** What a lot says of each thing, or what it takes over where it says nothing. */
const orInherited = (own: readonly Standing[], inherited: readonly Standing[]) =>
  own.map((said, index) => (said === 'unsaid' ? inherited[index]! : said))

/** What a lot says of a step, from what it says of each thing the step was for. */
function together(want: Want, standings: readonly Standing[]): Standing {
  const [decides, otherwise]: Standing[] =
    want.by === 'any' ? ['wants', 'declines'] : ['declines', 'unsaid']
  return [decides!, otherwise!].find((standing) => standings.includes(standing)) ?? standings[0]!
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

/**
 * The files that answer for a lot: its own, or its Part's. On another Part, new or not, it goes by
 * the one the step was planned from, which keeps its file. With no Part for now it may be either.
 */
function filesFor(
  { partSubjectId, part }: FileWant,
  lotId: string,
  { files, parts, subjects }: Choices,
): (ChosenFile | null | undefined)[] {
  if (partSubjectId === null) {
    return [files.get(lotId)]
  }
  const planned = files.get(partSubjectId)
  const now = subjects.get(lotId)
  const own = now ? files.get(now) : undefined
  if (!parts.has(lotId)) {
    return [own, planned]
  }
  const isOnPart = part !== null && parts.get(lotId) === part
  return [isOnPart && own !== undefined ? own : planned]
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
  /** Whether it chose any of what the step was for, and so has something to clear. */
  hasChoice: boolean
}

type Successors = ReadonlyMap<string, readonly string[]>

/**
 * The lots that a lot is now, itself or the last ones it was split or merged into, which want this.
 * Each takes what the lot it came from said of each thing, unless it chose for itself before or since.
 */
function wantingNow(
  lotId: string,
  want: Want,
  standingsFor: (lotId: string) => Standing[],
  successors: Successors,
): Wanting[] {
  const found: Wanting[] = []
  // Lots split and merged again meet on many paths, so each is followed once for what it inherits.
  const seen = new Set<string>()

  const follow = (id: string, inherited: Standing[]) => {
    const path = `${id}:${inherited.join()}`
    if (seen.has(path)) {
      return
    }
    seen.add(path)
    const own = standingsFor(id)
    const standings = orInherited(own, inherited)
    const next = successors.get(id)
    if (next) {
      next.forEach((lot) => follow(lot, standings))
    } else if (together(want, standings) === 'wants') {
      const standing = together(want, own) === 'wants' ? 'wants' : 'unsaid'
      found.push({ lotId: id, want, standing, hasChoice: own.includes('wants') })
    }
  }

  follow(lotId, fromPlan(want))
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
    const standingsFor = (lot: string) =>
      eachOf(want).map((one) => standingOf(one, lot, choices, planned.made))

    return {
      isKnown: together(want, orInherited(standingsFor(lotId), fromPlan(want))) !== 'unsaid',
      wanting: wantingNow(lotId, want, standingsFor, successors),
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
  if ('wants' in want) {
    return want.wants.some((one) => saidSince({ lotId, want: one }, choices, approvedAt))
  }
  if (want.by === 'field') {
    return saidSince({ lotId, want: want.there }, choices, approvedAt)
  }
  if (want.by !== 'value' && want.by !== 'company') {
    return false
  }
  const field = want.by === 'value' ? want.template : want.role
  const at = choices.times.get(`${lotId}:${want.part}:${field}`)
  return at !== undefined && at > approvedAt
}
