import type {
  CaptureSnapshotDto,
  MediaSnapshotDto,
  SupportedEffectResultDto,
} from '@invimport/contracts'
import { mediaDisplayLabels } from '#/media/identity-labels'
import { written } from './catalogue-results'
import { isMakerFile } from './existing-part-results'

type Effect = SupportedEffectResultDto

/** The files a round put on a Part or its manufacturer part, by the version each sent. */
const PART_FILES: ReadonlySet<Effect['kind']> = new Set([
  'part_attachment',
  'part_image',
  'datasheet_fill',
  'manufacturer_datasheet',
])

export type FileNames = ReadonlyMap<string, string>

/** Each version by its file's name, with the pages of it that were cut. */
export function fileNames(media: Pick<MediaSnapshotDto, 'evidence' | 'removed'>): FileNames {
  const labels = mediaDisplayLabels(media.evidence, media.removed)
  const names = new Map(labels.versions)
  const files = [
    ...media.evidence,
    ...(media.removed ?? []).map((item) => ({
      id: item.id,
      versions: item.removed_versions ?? [],
    })),
  ]
  for (const file of files) {
    for (const version of file.versions) {
      if (version.kind === 'original') {
        names.set(version.id, labels.evidence.get(file.id)!)
      }
    }
  }
  return names
}

/** The name of the file an effect sends, when the batch's files have been read. */
export const sentFile = ({ kind, inputs }: Effect, names: FileNames) =>
  PART_FILES.has(kind) ? names.get(inputs.version_id ?? '') : undefined

/** The existing Part a file goes on: a fill names it, and an attachment by where it is sent. */
export const existingPart = ({ inputs }: Effect) =>
  inputs.part || /^existing:(\d+)$/.exec(inputs.destination_key ?? '')?.[1]

/**
 * The record a file goes on, and its page in InvenTree when the plan names one. `effects`
 * are the round's, then the batch's other rounds'.
 */
export function fileRecord(
  effect: Effect,
  effects: readonly Effect[],
  batch: CaptureSnapshotDto,
): { name: string; path?: string } | undefined {
  if (!PART_FILES.has(effect.kind)) {
    return undefined
  }
  if (isMakerFile(effect)) {
    const { manufacturer_part: held, manufacturer_part_operation_key: key } = effect.inputs
    const made = effects.find((item) => item.operation_key === key)
    const name = held ? `#${held}` : made && (written(made, effects, batch) ?? made.inputs.MPN)
    return { name: name ? `manufacturer part ${name}` : 'the manufacturer part' }
  }
  const pk = existingPart(effect)
  if (pk) {
    const read = batch.observations.findLast((item) => item.model === 'part' && item.pk === pk)
    return { name: `Part ${read?.label ?? `#${pk}`}`, path: `web/part/${pk}/` }
  }
  const { part_subject_id: subject } = effect
  const made = effects.find(
    (item) => item.kind === 'create_part' && item.part_subject_id === subject,
  )
  const label = made?.inputs.name ?? batch.parts.find((part) => part.id === subject)?.label
  return { name: label ? `Part ${label}` : 'the Part' }
}
