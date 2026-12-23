import type { ValidationIssue } from '../validation-issues.ts'

/** What an Examine session was given that a corrected proposal names. */
export interface KnownSources {
  lotId: string
  observationSetVersion: string
  observation: { id: string; revision: string }
  photo: { evidenceId: string; versionId: string; sha256: string }
  maker: string
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type JsonObject = { [key: string]: Json }

const LINES = [
  'MOTOROLA',
  'SN74LS688N',
  '8-BIT MAGNITUDE COMPARATOR',
  'PACKAGE: DIP-20   DATE CODE: 9509',
  'SN74LS688N',
  'XAA9509',
]

/**
 * Four `propose` calls one live `gpt-6-luna` Examine turn made for a drawn packet label, in order
 * and as it sent them but for the IDs. The model saw no field shapes, so it guessed them: short
 * references where whole sources belong, no top-level source, and its own names inside markings,
 * candidates and the maker.
 */
export function refusedProposals(known: KnownSources): { proposal: JsonObject }[] {
  const observed = { kind: 'evidence_observation', evidence_observation_id: known.observation.id }
  const photo = { kind: 'media_version', version_id: known.photo.versionId }
  const set = {
    kind: 'observation_set',
    lot_id: known.lotId,
    version: known.observationSetVersion,
  }

  const identity = (cited: JsonObject, sources: Json[]): JsonObject => ({
    schema_version: 'examine-identity/2',
    subject_id: known.lotId,
    summary: 'The packet label and pictured device both read SN74LS688N; the label names Motorola.',
    markings: LINES.map((text) => ({ text, confidence: 'high', sources: [cited] })),
    candidates: [
      {
        value: 'SN74LS688N',
        confidence: 'high',
        reason: 'The main label and pictured device both print SN74LS688N.',
        sources: [cited],
      },
    ],
    maker: { value: 'Motorola', method: 'text', confidence: 'high', sources: [cited] },
    relies_on: { fields: ['identity'], sources: [set, cited] },
    sources,
  })

  const facts: JsonObject = {
    schema_version: 'examine-facts/1',
    subject_id: known.lotId,
    summary: 'The label states five parts and date code 9509; the seal is not visible.',
    quantity: {
      value: 5,
      basis: 'The label states QTY: 5; the seal is not visible, so this trusts the label.',
      confidence: 'medium',
      sources: [observed],
    },
    packaging: { determined: false, why: 'No physical container or seal is visible.' },
    date_code: { value: '9509', confidence: 'high', sources: [observed] },
    condition: { determined: false, why: 'The image does not show whether the parts are unused.' },
    nos_signals: [
      {
        value: 'Date code 9509 is printed on the label.',
        confidence: 'medium',
        sources: [observed],
      },
    ],
    relies_on: { fields: ['quantity'], sources: [set] },
    sources: [],
  }
  const counted: JsonObject = {
    ...identity(photo, [photo]),
    quantity: {
      value: 5,
      basis: 'The label states QTY: 5; this trusts the label.',
      confidence: 'medium',
      sources: [photo],
    },
    relies_on: { fields: ['identity', 'quantity'], sources: [set, photo] },
  }
  return [
    { proposal: identity(observed, []) },
    { proposal: facts },
    { proposal: counted },
    { proposal: identity(photo, [photo]) },
  ]
}

/** The field a required issue asks for, read from what the session was given. */
function requested(field: string, known: KnownSources): Json {
  const values: Record<string, Json> = {
    evidence_id: known.photo.evidenceId,
    name: known.maker,
    observation_id: known.observation.id,
    revision: known.observation.revision,
    sha256: known.photo.sha256,
  }
  if (!Object.hasOwn(values, field)) {
    throw new Error(`refusal asks for ${field}, which nothing the session read gives`)
  }
  return values[field]
}

function retyped(value: Json, type: string): Json {
  if (type === 'array') {
    return [value]
  }
  if (type === 'object' && Array.isArray(value)) {
    return value[0]
  }
  if (type === 'string') {
    return String(value)
  }
  throw new Error(`no way to make the value a ${type}`)
}

/** Does what one issue says to `args` and nothing else. */
function correct(args: JsonObject, issue: ValidationIssue, known: KnownSources): void {
  const tokens = issue.path.split('/').slice(1)
  const last = tokens.pop()!
  const parent = tokens.reduce<Json>((value, token) => (value as JsonObject)[token], args)
  const holder = parent as JsonObject
  if (issue.rule === 'required') {
    holder[last] = requested(last, known)
  } else if (issue.rule === 'additionalProperties') {
    const named = /^Unsupported field\. Use only: (.+)\.$/.exec(issue.reason)
    if (!named) {
      throw new Error(`refusal at ${issue.path} does not say which fields to keep`)
    }
    const allowed = named[1].split(', ')
    holder[last] = Object.fromEntries(
      Object.entries(holder[last] as JsonObject).filter(([field]) => allowed.includes(field)),
    )
  } else if (issue.rule === 'type') {
    holder[last] = retyped(holder[last], /: (\w+)\.$/.exec(issue.reason)?.[1] ?? 'value')
  } else if (issue.rule === 'minItems' && issue.path === '/proposal/sources') {
    holder[last] = [
      {
        kind: 'media_version',
        evidence_id: known.photo.evidenceId,
        version_id: known.photo.versionId,
        sha256: known.photo.sha256,
      },
    ]
  } else if (issue.rule === 'not_allowed' && issue.reason.startsWith('List the source in')) {
    const reliesOn = (args.proposal as JsonObject).relies_on as { sources: Json[] }
    reliesOn.sources.push({ ...(holder[last] as JsonObject), revision: known.observation.revision })
  } else if (issue.rule === 'not_allowed' && Array.isArray(parent)) {
    parent.splice(Number(last), 1)
  } else if (issue.rule === 'not_allowed') {
    delete holder[last]
  } else if (issue.rule === 'question_material_required') {
    holder[last] = { prompt: 'What does the label show?', free_text: true }
  } else {
    throw new Error(`no correction for ${issue.rule} at ${issue.path}: ${issue.reason}`)
  }
}

/** The arguments a reader who follows a refusal to the letter, and infers nothing, sends next. */
export function followRefusal<T extends object>(
  args: T,
  issues: readonly ValidationIssue[],
  known: KnownSources,
): T {
  const next = structuredClone(args)
  for (const issue of issues) {
    correct(next as JsonObject, issue, known)
  }
  return next
}
