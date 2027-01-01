import { DEFAULT_DECISION_SETTINGS } from '../agents.ts'
import { Type } from '@sinclair/typebox'
import type { CaptureSnapshotDto } from '../capture.ts'
import { schemas } from '../index.ts'
import { BatchMatch } from '../match.ts'
import { FillSource, type BatchRecordsDto } from '../records.ts'
import { projectRecords, type RecordsInput } from '../records-projection.ts'
import { Id, PositivePk } from '../scalars.ts'
import { checkedCapture } from './capture.ts'
import { checked, checkedArgument, checkedPart } from './checked.ts'
import { checkedProcessing } from './processing.ts'

const LotGroup = Type.Object({ lot: Id, ids: Type.Array(Id) })

/** Every option `projectRecords` takes besides the Capture read and `lotGroups`, closed against typos. */
const RecordsOptions = Type.Object(
  {
    processing: Type.Optional(schemas.ProcessingSnapshot),
    match: Type.Optional(BatchMatch),
    partImages: Type.Optional(
      Type.Array(Type.Object({ lotId: Id, versionId: Id }, { additionalProperties: false })),
    ),
    datasheets: Type.Optional(
      Type.Array(Type.Object({ subjectId: Id, versionId: Id }, { additionalProperties: false })),
    ),
    fillConfirmations: Type.Optional(
      Type.Array(
        Type.Object(
          {
            lot_id: Id,
            part_pk: PositivePk,
            template_pk: PositivePk,
            value: Type.String(),
            source: FillSource,
          },
          { additionalProperties: false },
        ),
      ),
    ),
    stageEffects: Type.Optional(Type.Boolean()),
    stockDetails: Type.Optional(Type.Boolean()),
    catalogueCreation: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
)

/**
 * The Records read the server would send for these reads: it runs the same projection the
 * server's Records route runs, so a fixture cannot hold records the reads don't produce.
 */
export function batchRecords(
  capture: CaptureSnapshotDto,
  input: Partial<Omit<RecordsInput, 'capture'>> = {},
): BatchRecordsDto {
  // Every value the caller supplies is checked before anything is derived from it.
  checkedCapture(capture)
  // `lotGroups` is a `Map`, which is not JSON data; it is checked on its own below.
  checkedArgument('RecordsOptions', input)
  checkedPart(
    'RecordsOptions',
    RecordsOptions,
    Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'lotGroups')),
  )
  // The server reads Processing in the same transaction as Capture (`records/reader.service.ts`).
  if (input.processing) {
    checkedProcessing(input.processing, capture)
  }
  const groups = input.lotGroups
  if (groups !== undefined && groups !== null) {
    if (!(groups instanceof Map)) {
      throw new Error('RecordsOptions refuses the built value: /lotGroups')
    }
    // Each lot maps to the evidence groups that set its location.
    for (const [lot, ids] of groups) {
      checkedPart(`RecordsOptions /lotGroups ${String(lot)}`, LotGroup, { lot, ids })
    }
  }
  return checked(
    'BatchRecords',
    projectRecords({
      settings: DEFAULT_DECISION_SETTINGS,
      processing: undefined,
      lotGroups: null,
      ...input,
      capture,
    }),
  )
}
