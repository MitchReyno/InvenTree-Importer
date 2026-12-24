import { canonical } from '@invimport/contracts/json'
import { sha256 } from '#/db/authority.ts'
import type { AttachmentOperation } from '#/execution/media-plan.ts'
import type { EffectsPlan } from './effects-plan.ts'
import { logicalEffectKey } from './effects-keys.ts'

/** The steps `/4` and `/5` plans derive from each stock line; only a `/5` line has tags. */
export type StockStepKind = 'link_stock_barcode' | 'stock_tags' | 'stock_attachment'

/**
 * InvenTree 1.5.0 refuses an attachment or image over 10 MiB (`attachment_over_upload_limit.json`),
 * its default for `INVENTREE_UPLOAD_MAX_SIZE`. A `/5` plan's bytes are read by it, so another limit
 * needs a new plan version.
 */
export const SERVER_UPLOAD_LIMIT_BYTES = 10 * 1024 * 1024
export const SERVER_UPLOAD_LIMIT = `${SERVER_UPLOAD_LIMIT_BYTES / 1024 / 1024} MiB`

export function overServerLimit(file: { byteSize: string }) {
  return Number(file.byteSize) > SERVER_UPLOAD_LIMIT_BYTES
}

export function linkEffectKey(stockOperationKey: string) {
  return logicalEffectKey(stockOperationKey, 'link_stock_barcode')
}

export function tagsEffectKey(stockOperationKey: string) {
  return logicalEffectKey(stockOperationKey, 'stock_tags')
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
}

/** The step names its tags by digest; the stock line holds them. */
function tagsStep(line: StockLine, tags: readonly string[]): StockStep {
  return {
    operationKey: tagsEffectKey(line.operationKey),
    partSubjectId: line.operationKey,
    kind: 'stock_tags',
    dependencies: [line.operationKey, linkEffectKey(line.operationKey)],
    input: {
      tag_count: String(tags.length),
      tags_sha256: sha256(canonical(tags)).toString('hex'),
    },
  }
}

/**
 * Per stock line, in plan order: its barcode link, which needs the confirmed create, then its tags
 * and its attachments, which also need the link, so neither ever names an unattributed item.
 */
export function stockSteps(
  lines: readonly StockLine[],
  attachments: readonly AttachmentOperation[],
): StockStep[] {
  return lines.flatMap((line) => {
    const link: StockStep = {
      operationKey: linkEffectKey(line.operationKey),
      partSubjectId: line.operationKey,
      kind: 'link_stock_barcode',
      dependencies: [line.operationKey],
      input: { barcode: line.barcode },
    }
    const uploads = attachments
      .filter((attachment) => attachment.stockOperationKey === line.operationKey)
      .map((attachment): StockStep => ({
        operationKey: stockAttachmentKey(attachment.artifactKey),
        partSubjectId: line.operationKey,
        kind: 'stock_attachment',
        dependencies: [line.operationKey, link.operationKey],
        input: { artifact: attachment.artifactKey, version: attachment.versionId },
      }))
    return [link, ...(line.tags?.length ? [tagsStep(line, line.tags)] : []), ...uploads]
  })
}

/** Steps derived from stock lines; they do not count against the catalogue effect budget. */
export function isStockStepKind(kind: string): kind is StockStepKind {
  return kind === 'link_stock_barcode' || kind === 'stock_tags' || kind === 'stock_attachment'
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
  return files.filter((file) => overServerLimit(file.version))
}
