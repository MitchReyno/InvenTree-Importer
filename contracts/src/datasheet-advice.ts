import {
  INVENTREE_UPLOAD_LIMIT,
  isUsableVersion,
  overInvenTreeLimit,
  type MediaSnapshotDto,
  type MediaVersionDto,
} from './media.ts'
import type { BatchRecordDto } from './records.ts'
import type { MediaKinds } from './records-sources.ts'

/** What Research gave as a lot's datasheet: a web address, a file of the batch, both or neither. */
export interface ResearchDatasheet {
  url?: string
  version?: { version_id: string }
}
type DatasheetFetch = NonNullable<BatchRecordDto['datasheet_fetch']>
type FetchedCopy = NonNullable<DatasheetFetch['copy']>

/** The newest copy fetched from each address. */
export type FetchedCopies = ReadonlyMap<string, FetchedCopy>

/**
 * What Research found for a Part's datasheet: a PDF of the batch, a web address the operator can
 * fetch, or a datasheet with neither.
 */
export type FoundDatasheet =
  | { kind: 'file'; tooLarge: boolean }
  | { kind: 'address'; fetch: DatasheetFetch }
  | { kind: 'neither' }

export const TOO_LARGE_FOR_INVENTREE = `over ${INVENTREE_UPLOAD_LIMIT}, the most InvenTree takes`

/** Where a Part's attachment is chosen: Lots shows none until its form is open. */
export const PART_ATTACHMENT_PLACE = 'as the attachment under “Edit shared Part” in Lots'

export const WITHOUT_DATASHEET = 'Or choose “No attachment for this Part” there.'

function copyState(version: MediaVersionDto): FetchedCopy['state'] {
  if (version.state === 'queued') {
    return 'preparing'
  }
  return isUsableVersion(version) ? 'usable' : 'unusable'
}

export function fetchedCopiesOf(media: Pick<MediaSnapshotDto, 'evidence'>): FetchedCopies {
  const newest = new Map<string, { at: string; copy: FetchedCopy }>()
  for (const { id, fetched_from: source, versions } of media.evidence) {
    const original = versions.find((version) => version.kind === 'original')
    if (source && original && source.fetched_at > (newest.get(source.url)?.at ?? '')) {
      const state = copyState(original)
      const tooLarge = state === 'usable' && overInvenTreeLimit(original.byte_size)
      newest.set(source.url, {
        at: source.fetched_at,
        copy: { evidence_id: id, state, ...(tooLarge ? { too_large: true as const } : {}) },
      })
    }
  }
  return new Map([...newest].map(([url, { copy }]) => [url, copy]))
}

/** The batch's file versions InvenTree would refuse for their size, and what each is. */
export type LargeVersions = ReadonlyMap<string, MediaVersionDto['kind']>

export function largeVersionsOf(media: Pick<MediaSnapshotDto, 'evidence'>): LargeVersions {
  return new Map(
    media.evidence
      .flatMap(({ versions }) => versions)
      .filter((version) => overInvenTreeLimit(version.byte_size))
      .map((version) => [version.id, version.kind]),
  )
}

/** The batch's files, as naming a Part's datasheet needs them. */
export interface DatasheetFiles {
  copies: FetchedCopies
  large: LargeVersions
  kinds: MediaKinds
}

/**
 * The one datasheet to name for a Part, whichever of its lots' Research found it: a file, the
 * first InvenTree takes if any; else the first address; else neither. Records' offer and texts and
 * preparation's block all ask this, so they name the same one. Undefined when no lot has any.
 */
export function foundDatasheet(
  lotIds: readonly string[],
  datasheetOf: (lotId: string) => ResearchDatasheet | undefined,
  { copies, large, kinds }: DatasheetFiles,
): FoundDatasheet | undefined {
  const given = lotIds.flatMap((lotId) => {
    const datasheet = datasheetOf(lotId)
    return datasheet ? [{ lotId, ...datasheet }] : []
  })
  // Research may cite a photo of a page, which is no datasheet to attach or cut.
  const files = given.flatMap(({ version }) =>
    version && kinds.get(version.version_id) !== 'photo' ? [version.version_id] : [],
  )
  if (files.length) {
    return { kind: 'file', tooLarge: files.every((version) => large.has(version)) }
  }
  for (const { lotId, url } of given) {
    if (url !== undefined) {
      const copy = copies.get(url)
      return { kind: 'address', fetch: { lot_id: lotId, url, ...(copy ? { copy } : {}) } }
    }
  }
  return given.length ? { kind: 'neither' } : undefined
}

const FOUND_FILE = 'Research found the datasheet in this batch’s files'
const FETCHED = 'The datasheet was fetched'

/** What to do about a file InvenTree would refuse for its size: only a PDF can be cut. */
export function smallerFileAdvice({
  kind,
  media_type,
}: Pick<MediaVersionDto, 'kind' | 'media_type'>) {
  if (media_type !== 'application/pdf') {
    return 'Choose a smaller file.'
  }
  return kind === 'derived'
    ? 'Cut fewer pages in Capture, then choose them instead.'
    : 'Cut out the pages you need in Capture, then choose them instead.'
}

/**
 * What was found for a Part's datasheet and the next step, which ends in the Part's own attachment.
 * A lot's attachment is for its stock item, and there is no Part's until the Part is confirmed.
 * `readOn` says whether it is read on the Part's record, which has the Fetch PDF button.
 */
export function datasheetAdvice(
  found: FoundDatasheet,
  { hasPart = true, readOn }: { hasPart?: boolean; readOn: 'record' | 'elsewhere' },
): string {
  const pick = hasPart ? 'choose' : 'confirm the Part and choose'
  const place = `${PART_ATTACHMENT_PLACE}.`
  const record = readOn === 'record' ? 'this record' : 'the Part’s record'
  const cut = `Cut out the pages you need in Capture, then ${pick} them ${place}`
  const choose = `${hasPart ? 'Choose' : 'Confirm the Part, then choose'} it, or pages cut from it in Capture, ${place}`
  switch (found.kind) {
    case 'file':
      return found.tooLarge
        ? `${FOUND_FILE}, but it is ${TOO_LARGE_FOR_INVENTREE}. ${cut}`
        : `${FOUND_FILE}. ${choose}`
    case 'neither':
      return `Research found a datasheet but gave no PDF or web address for it. Add the PDF in Capture, then ${pick} it ${place}`
    case 'address':
      break
  }
  const { copy } = found.fetch
  if (!copy) {
    return `Research found only a web address for the datasheet. Use Fetch PDF on ${record} or add the PDF in Capture, then ${pick} it ${place}`
  }
  if (copy.state === 'usable') {
    return copy.too_large
      ? `${FETCHED}, but it is ${TOO_LARGE_FOR_INVENTREE}. ${cut}`
      : `${FETCHED}. ${choose}`
  }
  return copy.state === 'preparing'
    ? `${FETCHED}, and the copy is still being checked. Once it is ready, ${pick} it ${place}`
    : `${FETCHED}, but the copy can’t be opened as a PDF. Fetch it again or add another PDF in Capture, then ${pick} it ${place}`
}
