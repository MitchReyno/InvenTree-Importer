import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { DATASHEET_COMMENT, gapsFillKey } from '#/execution/effects/stage-effects-scope.ts'
import { stockAttachmentKey } from '#/execution/effects/stock-steps.ts'
import { partTransferKey } from './part-attachment-plan.ts'
import type { PartAttachmentWire } from './part-attachment-wire.ts'

/** The upload the plan gives an attachment effect on this Part or item; null for any other effect. */
export function expectedAttachment(
  plan: EffectsPlan,
  { kind, operationKey }: { kind: string; operationKey: string },
  parentPk: string,
): PartAttachmentWire | null {
  if (kind === 'part_attachment') {
    const transfer = plan.partAttachments.find((item) => partTransferKey(item) === operationKey)
    return transfer
      ? { artifactKey: transfer.artifactKey, partPk: parentPk, version: transfer.version }
      : null
  }
  if (kind === 'stock_attachment') {
    const attachment = plan.attachments.find(
      (item) => stockAttachmentKey(item.artifactKey) === operationKey,
    )
    return attachment
      ? {
          artifactKey: attachment.artifactKey,
          partPk: parentPk,
          version: attachment,
          modelType: 'stockitem',
        }
      : null
  }
  const fill = plan.gapsFills?.find((item) => gapsFillKey(item) === operationKey)
  return kind === 'datasheet_fill' && fill?.kind === 'datasheet'
    ? {
        artifactKey: fill.artifactKey,
        partPk: parentPk,
        version: fill.version,
        comment: DATASHEET_COMMENT,
      }
    : null
}
