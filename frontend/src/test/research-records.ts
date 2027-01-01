import { validate, type ResearchIdentityV1Dto, type ResearchV1Dto } from '@invimport/contracts'
import { examineIds } from './examine-records'

const photo = {
  kind: 'media_version' as const,
  evidence_id: examineIds.evidence,
  version_id: examineIds.version,
  sha256: 'a'.repeat(64),
}
const datasheet = {
  kind: 'web_page' as const,
  url: 'https://example.com/lm337.pdf',
  title: 'LM337 datasheet',
}
const listing = { kind: 'web_page' as const, url: 'https://example.com/listing' }

const reliesOn = { fields: ['identity' as const], sources: [photo] }

/** Research's Part values: a parameter whose sources disagree, the others each from one source. */
export const researchedPart: ResearchV1Dto = {
  schema_version: 'research/1',
  subject_id: examineIds.lot,
  summary: 'LM337T, an adjustable negative regulator.',
  sources: [photo, datasheet, listing],
  relies_on: { ...reliesOn, fields: ['research'] },
  manufacturer: {
    company: {
      choice: 'proposed_new',
      name: 'Texas Instruments',
      reason: 'Named on the datasheet.',
      sources: [datasheet],
      confidence: 'high',
    },
    mpn: 'LM337T',
    sources: [photo, datasheet],
    confidence: 'high',
  },
  category: {
    choice: 'proposed_new',
    name: 'Linear regulators',
    reason: 'No category fits.',
    sources: [datasheet],
    confidence: 'medium',
  },
  name: { text: 'LM337T', sources: [photo], confidence: 'high' },
  type: { text: 'Voltage regulator', sources: [datasheet], confidence: 'high' },
  description: {
    text: 'Adjustable negative regulator, TO-220.',
    sources: [datasheet],
    confidence: 'high',
  },
  parameters: [
    {
      name: 'Output voltage',
      value: '-37 V',
      template: null,
      category_mapping: null,
      sources: [datasheet],
      confidence: 'medium',
      alternatives: [{ value: '-40 V', sources: [listing], confidence: 'low' }],
      chosen_because: 'The datasheet outranks the listing.',
    },
  ],
}

/** Research's identity amendment, with an alias and a cross-reference. */
export const researchedIdentity: ResearchIdentityV1Dto = {
  schema_version: 'research-identity/1',
  subject_id: examineIds.lot,
  summary: 'Identified as LM337T.',
  sources: [photo, datasheet],
  relies_on: reliesOn,
  resolution: 'resolved',
  mpn: 'LM337T',
  mpn_evidence: { confidence: 'high', sources: [photo, datasheet] },
  manufacturer: 'Texas Instruments',
  manufacturer_evidence: { confidence: 'medium', sources: [datasheet] },
  aliases: [
    { value: 'LM337T/NOPB', kind: 'mpn', sources: [datasheet], confidence: 'high' },
    { value: 'TK-337', kind: 'house_number', sources: [photo], confidence: 'low' },
  ],
  cross_references: [
    {
      mpn: 'UA7905',
      manufacturer: 'Texas Instruments',
      relation: 'similar',
      sources: [datasheet],
      confidence: 'low',
    },
  ],
}

/** An amendment that found no part number, with what it tried. */
export const unresolvedIdentity: ResearchIdentityV1Dto = {
  schema_version: 'research-identity/1',
  subject_id: examineIds.lot,
  summary: 'No match for the marking.',
  sources: [photo],
  relies_on: reliesOn,
  resolution: 'unresolved',
  tried: ['The marking as an MPN', 'The logo'],
}

validate('ResearchV1', researchedPart)
validate('ResearchIdentityV1', researchedIdentity)
validate('ResearchIdentityV1', unresolvedIdentity)
