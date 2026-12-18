import type { BriefEntryDto, SealedBriefDto } from '@invimport/contracts'
import {
  BRIEF_OPENING_MAX_BYTES,
  openingBrief,
  pageToken,
} from '#/processing/brief/brief-pages.service.ts'

export interface LotOpeningInput {
  lotId: string
  brief: SealedBriefDto
}

function batchEntries(brief: SealedBriefDto) {
  return brief.pages.flatMap((page) =>
    (page.entries ?? []).filter(
      (entry) =>
        entry.kind === 'batch' ||
        entry.kind === 'setting_note' ||
        (entry.kind === 'instruction' && entry.group_id === null),
    ),
  )
}

function jsonBytes(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value))
}

/** Hoist only batch facts identical in every member's sealed, redacted input. */
function sharedBatchEntries(lots: readonly LotOpeningInput[], budget: number) {
  const [first, ...others] = lots
  const shared: BriefEntryDto[] = []
  const keys = others.map(
    (lot) => new Set(batchEntries(lot.brief).map((entry) => JSON.stringify(entry))),
  )
  for (const entry of batchEntries(first.brief)) {
    if (
      keys.every((set) => set.has(JSON.stringify(entry))) &&
      jsonBytes([...shared, entry]) <= budget
    ) {
      shared.push(entry)
    }
  }
  return shared
}

export function groupBrief(lots: readonly LotOpeningInput[], attemptId: string) {
  const envelope = jsonBytes({ shared: [], lots: [] }) + lots.length
  const share = Math.floor((BRIEF_OPENING_MAX_BYTES - envelope) / (lots.length + 1))
  const shared = sharedBatchEntries(lots, share)
  const sharedKeys = new Set(shared.map((entry) => JSON.stringify(entry)))
  const sections = lots.map(({ lotId, brief }) => {
    const pages = brief.pages.map((page) => {
      if (!page.entries) {
        return page
      }
      const entries = page.entries.filter((entry) => !sharedKeys.has(JSON.stringify(entry)))
      return { ...page, entries, entry_count: entries.length }
    })
    const section = openingBrief(
      { ...brief, pages },
      (page, shown, total) => ({
        shown,
        total,
        tool: 'read_lot',
        arguments: {
          lot_id: lotId,
          page_token: pageToken({ attemptId, view: 'sealed', digest: brief.sha256, page }),
        },
      }),
      share - jsonBytes({ lot_id: lotId }),
    )
    return { lot_id: lotId, ...section }
  })
  return { shared, lots: sections }
}
