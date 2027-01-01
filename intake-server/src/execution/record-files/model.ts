/** The records InvenTree takes attachments on that a `/5` round can write to, by its model types. */
export const RECORD_FILE_MODELS = [
  'part',
  'manufacturerpart',
  'supplierpart',
  'stockitem',
  'company',
  'purchaseorder',
] as const
export type RecordFileModel = (typeof RECORD_FILE_MODELS)[number]

/** What a file is: a round's account of one record, or the batch's evidence for its order. */
export type RecordFilePurpose = 'provenance' | 'archive'

/** What `executor_record_file` keeps at most of a provenance file. */
export const MAX_RECORD_FILE_BYTES = 262144
