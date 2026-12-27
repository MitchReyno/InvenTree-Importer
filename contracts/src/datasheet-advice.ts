import {
  INVENTREE_UPLOAD_LIMIT,
  isUsableVersion,
  overInvenTreeLimit,
  type MediaSnapshotDto,
  type MediaVersionDto,
} from './media.ts'
import type { BatchRecordDto } from './records.ts'

/** What Research gave as a lot's datasheet: a web address, a file of the batch, or both. */
export interface ResearchDatasheet {
  url?: string
  version?: { version_id: string }
}
type DatasheetFetch = NonNullable<BatchRecordDto['datasheet_fetch']>
type FetchedCopy = NonNullable<DatasheetFetch['copy']>

/** The newest copy fetched from each address. */
export type FetchedCopies = ReadonlyMap<string, FetchedCopy>

/** What there is to choose as a Part's datasheet: a file of the batch, or an address and its copy. */
export type FoundDatasheet =
  | { kind: 'file'; tooLarge: boolean }
  | { kind: 'address'; copy?: Pick<FetchedCopy, 'state' | 'too_large'> }

export const TOO_LARGE_FOR_INVENTREE = `over ${INVENTREE_UPLOAD_LIMIT}, the most InvenTree takes`

export const WITHOUT_DATASHEET = 'To go without one, choose “No attachment for this Part” there.'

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

/**
 * The address to fetch a Part's datasheet from: the first of its lots whose own Research names one
 * without a file. The server fetches only a lot's own address.
 */
export function datasheetFetch(
  lotIds: readonly string[],
  datasheetOf: (lotId: string) => ResearchDatasheet | undefined,
  copies: FetchedCopies,
): DatasheetFetch | undefined {
  for (const lotId of lotIds) {
    const datasheet = datasheetOf(lotId)
    if (datasheet?.url !== undefined && datasheet.version === undefined) {
      const copy = copies.get(datasheet.url)
      return { lot_id: lotId, url: datasheet.url, ...(copy ? { copy } : {}) }
    }
  }
  return undefined
}

/**
 * What one lot's Research found, as its Part's record shows it: a file beats an address beside it,
 * and an address stands for the one the record offers to fetch, which may be another lot's.
 */
export function foundDatasheet(
  { version }: ResearchDatasheet,
  offer: DatasheetFetch | undefined,
  large: LargeVersions,
): FoundDatasheet {
  if (version) {
    return { kind: 'file', tooLarge: large.has(version.version_id) }
  }
  return { kind: 'address', ...(offer?.copy ? { copy: offer.copy } : {}) }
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
 */
export function datasheetAdvice(found: FoundDatasheet, hasPart: boolean): string {
  const pick = hasPart ? 'choose' : 'confirm the Part and choose'
  const place = 'as the Part’s attachment in Lots.'
  const cut = `Cut out the pages you need in Capture, then ${pick} them ${place}`
  const choose = `${hasPart ? 'Choose' : 'Confirm the Part, then choose'} it, or pages cut from it in Capture, ${place}`
  if (found.kind === 'file') {
    return found.tooLarge
      ? `${FOUND_FILE}, but it is ${TOO_LARGE_FOR_INVENTREE}. ${cut}`
      : `${FOUND_FILE}. ${choose}`
  }
  if (!found.copy) {
    return `Research found only a web address for the datasheet. Use Fetch PDF on the Part’s record or add the PDF in Capture, then ${pick} it ${place}`
  }
  const { state, too_large: tooLarge } = found.copy
  if (state === 'usable') {
    return tooLarge
      ? `${FETCHED}, but it is ${TOO_LARGE_FOR_INVENTREE}. ${cut}`
      : `${FETCHED}. ${choose}`
  }
  return state === 'preparing'
    ? `${FETCHED}, and the copy is still being checked. Once it is ready, ${pick} it ${place}`
    : `${FETCHED}, but the copy can’t be opened as a PDF. Fetch it again or add another PDF in Capture, then ${pick} it ${place}`
}
