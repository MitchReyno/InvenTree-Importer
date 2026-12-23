import type { ResearchV1Dto, SourceKindDto } from '@invimport/contracts'

type SourceKindFault = { path: string; reason: string }

/** What a value says it was read from, by the kinds of source that can hold it. */
const HELD_BY: Readonly<Record<SourceKindDto, 'batch' | 'page_or_file'>> = {
  label: 'batch',
  packing_slip: 'batch',
  handwriting: 'batch',
  distributor_page: 'page_or_file',
  manufacturer_page: 'page_or_file',
  datasheet: 'page_or_file',
}

const REASON = {
  batch:
    'A label, packing slip or handwriting is in the batch: cite its file or note, give the kind that fits, or leave source_kind out.',
  page_or_file:
    'Cite the page or the file of the batch it was read from, or leave source_kind out.',
}

function supported(kind: SourceKindDto, sources: readonly { kind: string }[]) {
  return HELD_BY[kind] === 'batch'
    ? sources.some((source) => source.kind !== 'web_page')
    : sources.some((source) => source.kind === 'web_page' || source.kind === 'media_version')
}

/**
 * The first value of a Research output whose source kind none of its own sources can be. Whose page
 * it is stays the agent's word: the app holds no address to check a manufacturer against.
 */
export function unsupportedSourceKind(proposal: ResearchV1Dto): SourceKindFault | undefined {
  return faultIn(proposal, '/proposal')
}

function faultIn(value: unknown, path: string): SourceKindFault | undefined {
  if (value === null || typeof value !== 'object') {
    return undefined
  }
  const { source_kind: kind, sources } = value as {
    source_kind?: SourceKindDto
    sources?: readonly { kind: string }[]
  }
  if (kind && sources && !supported(kind, sources)) {
    return { path: `${path}/source_kind`, reason: REASON[HELD_BY[kind]] }
  }
  for (const [key, item] of Object.entries(value)) {
    const fault = faultIn(item, `${path}/${key}`)
    if (fault) {
      return fault
    }
  }
  return undefined
}
