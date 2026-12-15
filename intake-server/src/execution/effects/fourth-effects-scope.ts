import type { AttachmentOperation } from '#/execution/media-plan.ts'

import { logicalEffectKey } from './effects-keys.ts'
import type { EffectsPlan } from './effects-plan.ts'

/** The two steps `bench-effects-plan/4` derives from each stock line and its attachments. */
export type FourthEffectKind = 'link_stock_barcode' | 'stock_attachment'

/** InvenTree 1.5.0 refuses an attachment or image over 10 MiB (`attachment_over_upload_limit.json`). */
export const SERVER_UPLOAD_LIMIT_BYTES = 10 * 1024 * 1024

export function linkEffectKey(stockOperationKey: string) {
  return logicalEffectKey(stockOperationKey, 'link_stock_barcode')
}

export function stockAttachmentKey(artifactKey: string) {
  return logicalEffectKey(artifactKey, 'stock_attachment')
}

interface FourthEffect {
  operationKey: string
  partSubjectId: string
  kind: FourthEffectKind
  dependencies: string[]
  input: Record<string, string>
}

/**
 * Per stock line, in plan order: its barcode link, which needs the confirmed create, then its
 * attachments, which also need the link, so an upload only ever names an attributed item.
 */
export function fourthEffects(
  operations: readonly { operationKey: string; barcode: string }[],
  attachments: readonly AttachmentOperation[],
): FourthEffect[] {
  return operations.flatMap((operation) => {
    const link = linkEffectKey(operation.operationKey)
    return [
      {
        operationKey: link,
        partSubjectId: operation.operationKey,
        kind: 'link_stock_barcode' as const,
        dependencies: [operation.operationKey],
        input: { barcode: operation.barcode },
      },
      ...attachments
        .filter((attachment) => attachment.stockOperationKey === operation.operationKey)
        .map((attachment) => ({
          operationKey: stockAttachmentKey(attachment.artifactKey),
          partSubjectId: operation.operationKey,
          kind: 'stock_attachment' as const,
          dependencies: [operation.operationKey, link],
          input: { artifact: attachment.artifactKey, version: attachment.versionId },
        })),
    ]
  })
}

/** Derived steps a `/4` plan adds; they do not count against the catalogue effect budget. */
export function isFourthEffectKind(kind: string): kind is FourthEffectKind {
  return kind === 'link_stock_barcode' || kind === 'stock_attachment'
}

/**
 * Each file a `/4` plan would upload that InvenTree 1.5.0 would refuse: stock attachments, Part
 * attachments, Part images, datasheets and new suppliers' logos. A stock attachment names its lot.
 */
export function uploadsOverServerLimit(
  plan: Pick<
    EffectsPlan,
    'attachments' | 'partAttachments' | 'partImages' | 'gapsFills' | 'companies'
  >,
) {
  const files = [
    ...plan.attachments.map((item) => ({ version: item, lotId: item.stockOperationKey })),
    ...plan.partAttachments.map((item) => ({ version: item.version, lotId: null })),
    ...(plan.partImages ?? []).map((item) => ({ version: item.version, lotId: null })),
    ...(plan.gapsFills ?? []).flatMap((fill) =>
      fill.kind === 'datasheet' ? [{ version: fill.version, lotId: null }] : [],
    ),
    ...(plan.companies ?? []).flatMap((company) =>
      company.spec.logo ? [{ version: company.spec.logo, lotId: null }] : [],
    ),
  ]
  return files.filter((file) => Number(file.version.byteSize) > SERVER_UPLOAD_LIMIT_BYTES)
}
