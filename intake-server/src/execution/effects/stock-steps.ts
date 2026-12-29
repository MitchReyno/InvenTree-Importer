import { canonical } from '@invimport/contracts/json'
import { overInvenTreeLimit } from '@invimport/contracts/media'
import { sha256 } from '#/db/authority.ts'
import type { AttachmentOperation } from '#/execution/media-plan.ts'
import { STOCK_NOTE_TITLE, noteHtml } from '#/inventory/note-html.ts'
import type { EffectsPlan } from './effects-plan.ts'
import { logicalEffectKey } from './effects-keys.ts'

/** The steps `/4` and `/5` plans derive from each stock line; only a `/5` line has tags or notes. */
export type StockStepKind = 'link_stock_barcode' | 'stock_tags' | 'stock_note' | 'stock_attachment'

export function linkEffectKey(stockOperationKey: string) {
  return logicalEffectKey(stockOperationKey, 'link_stock_barcode')
}

export function tagsEffectKey(stockOperationKey: string) {
  return logicalEffectKey(stockOperationKey, 'stock_tags')
}

export function noteEffectKey(stockOperationKey: string) {
  return logicalEffectKey(stockOperationKey, 'stock_note')
}

export function stockAttachmentKey(artifactKey: string) {
  return logicalEffectKey(artifactKey, 'stock_attachment')
}

interface StockStep {
  operationKey: string
  partSubjectId: string
  kind: StockStepKind
  dependencies: string[]
  input: Record<string, string>
}

interface StockLine {
  operationKey: string
  barcode: string
  tags?: readonly string[]
  details?: { notes?: string }
}

/** The step names its tags by digest; the stock line holds them. */
function tagsStep(line: StockLine, tags: readonly string[], after: string[]): StockStep {
  return {
    operationKey: tagsEffectKey(line.operationKey),
    partSubjectId: line.operationKey,
    kind: 'stock_tags',
    dependencies: after,
    input: {
      tag_count: String(tags.length),
      tags_sha256: sha256(canonical(tags)).toString('hex'),
    },
  }
}

/** The note is named by the digest of the HTML it sends; the stock line holds the text. */
function noteStep(line: StockLine, notes: string, after: string[]): StockStep {
  return {
    operationKey: noteEffectKey(line.operationKey),
    partSubjectId: line.operationKey,
    kind: 'stock_note',
    dependencies: after,
    input: { title: STOCK_NOTE_TITLE, content_sha256: sha256(noteHtml(notes)).toString('hex') },
  }
}

/**
 * Per stock line, in plan order: its barcode link, which needs the confirmed create, then its
 * tags, its note and its attachments, which also need the link, so none ever names an
 * unattributed item. A line received on an order has no link: the receive itself sets its barcode.
 */
export function stockSteps(
  lines: readonly StockLine[],
  attachments: readonly AttachmentOperation[],
  received: ReadonlySet<string> = new Set(),
): StockStep[] {
  return lines.flatMap((line) => {
    const linked = !received.has(line.operationKey)
    const link: StockStep = {
      operationKey: linkEffectKey(line.operationKey),
      partSubjectId: line.operationKey,
      kind: 'link_stock_barcode',
      dependencies: [line.operationKey],
      input: { barcode: line.barcode },
    }
    const after = [line.operationKey, ...(linked ? [link.operationKey] : [])]
    const uploads = attachments
      .filter((attachment) => attachment.stockOperationKey === line.operationKey)
      .map((attachment): StockStep => ({
        operationKey: stockAttachmentKey(attachment.artifactKey),
        partSubjectId: line.operationKey,
        kind: 'stock_attachment',
        dependencies: after,
        input: { artifact: attachment.artifactKey, version: attachment.versionId },
      }))
    return [
      ...(linked ? [link] : []),
      ...(line.tags?.length ? [tagsStep(line, line.tags, after)] : []),
      ...(line.details?.notes ? [noteStep(line, line.details.notes, after)] : []),
      ...uploads,
    ]
  })
}

const STOCK_STEP_KINDS = [
  'link_stock_barcode',
  'stock_tags',
  'stock_note',
  'stock_attachment',
] as const satisfies readonly StockStepKind[]

/** Steps derived from stock lines; they do not count against the catalogue effect budget. */
export function isStockStepKind(kind: string): kind is StockStepKind {
  return (STOCK_STEP_KINDS as readonly string[]).includes(kind)
}

/**
 * Each file a `/4` or `/5` plan would upload that InvenTree 1.5.0 would refuse: stock and Part
 * attachments, Part images, datasheets (a manufacturer part's included) and new suppliers' logos.
 * A stock attachment names its lot.
 */
export function uploadsOverServerLimit(
  plan: Pick<
    EffectsPlan,
    | 'attachments'
    | 'partAttachments'
    | 'partImages'
    | 'gapsFills'
    | 'companies'
    | 'manufacturerDatasheets'
  >,
) {
  const files = [
    ...plan.attachments.map((item) => ({ version: item, lotId: item.stockOperationKey })),
    ...plan.partAttachments.map((item) => ({ version: item.version, lotId: null })),
    ...(plan.partImages ?? []).map((item) => ({ version: item.version, lotId: null })),
    ...(plan.gapsFills ?? []).flatMap((fill) =>
      fill.kind === 'datasheet' ? [{ version: fill.version, lotId: null }] : [],
    ),
    // A file that also goes on the Part is named once.
    ...(plan.manufacturerDatasheets ?? [])
      .filter(
        ({ version }) =>
          !plan.partAttachments.some((item) => item.version.versionId === version.versionId),
      )
      .map((item) => ({ version: item.version, lotId: null })),
    ...(plan.companies ?? []).flatMap((company) =>
      company.spec.logo ? [{ version: company.spec.logo, lotId: null }] : [],
    ),
  ]
  return files.filter((file) => overInvenTreeLimit(file.version.byteSize))
}
