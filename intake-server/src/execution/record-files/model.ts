/** The records InvenTree takes attachments on that a `/5` round can write to, by its model types. */
export const RECORD_FILE_MODELS = [
  'part',
  'manufacturerpart',
  'supplierpart',
  'stockitem',
  'company',
] as const
export type RecordFileModel = (typeof RECORD_FILE_MODELS)[number]
