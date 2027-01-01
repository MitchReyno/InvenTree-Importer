/**
 * What a provenance file says of a round. Ready to add tells the operator each before they
 * approve, and a server test maps every field of a file to one, so a new field needs a row and words.
 */
export const PROVENANCE_FILE_FACTS = {
  record: 'the record it is attached to, and that it is a JSON file',
  steps: 'each step on the record and how it ended',
  values: 'each value sent, with the names of the records and photos it names',
  replaced: 'the value InvenTree held before',
  givers: 'who gave each value, and how sure an agent was',
  sources: 'what each value rests on, web addresses and page titles included',
  files: 'the name, size, sha256 and web address of each photo and document, never its bytes',
  batch: 'the batch’s name',
  lots: 'the names of the record’s lots',
  round: 'the round’s number, and when it was approved and its values were read',
  related: 'the other records made or changed for the record’s lots',
  ids: 'the app’s own IDs and digests',
} as const

export type ProvenanceFileFact = keyof typeof PROVENANCE_FILE_FACTS
