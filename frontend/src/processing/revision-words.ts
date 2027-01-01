import type {
  RevisionChangeKindDto,
  RevisionSourceDto,
  SessionHistoryDetailsDto,
} from '@invimport/contracts'

type Revision = Extract<SessionHistoryDetailsDto, { kind: 'revision' }>

type Stage = Extract<RevisionSourceDto, { kind: 'session' }>['stage']

const STAGE_CHANGE: Record<Stage, string> = {
  examine: 'Examine’s change',
  research: 'Research’s change',
  images: 'Images’ change',
}

/** Whose change it was; the app finding a mismatch, or no source, credits no one. */
function whose(source: RevisionSourceDto | undefined) {
  switch (source?.kind) {
    case 'operator':
      return 'your change'
    case 'session':
      return STAGE_CHANGE[source.stage]
    case 'match':
      return 'Match’s change'
    case 'app':
    case undefined:
      return 'a change'
  }
}

/** What one kind of change is about; a field change is named by the revision's own fields. */
function changeWords(kind: RevisionChangeKindDto, fields: Revision['fields']): string[] {
  switch (kind) {
    case 'field':
      return fields
    case 'reading':
    case 'reading_in_brief':
      return ['observation reading']
    case 'region':
      return ['observation region']
    case 'count':
      return ['observation count']
    case 'same_item':
      return ['observations of the same item']
    case 'observation':
      return ['the lot’s observations']
    case 'answer':
    case 'answer_in_brief':
      return ['answer']
    case 'evidence':
      return ['deleted evidence']
    case 'proposal':
      return ['proposal']
    case 'match':
      return ['Match outcome']
    case 'match_hold':
      return ['lot held for Match']
    case 'identity_hold':
      return ['lot held for its new identity']
    case 'open_question':
      return ['open question']
    case 'open_flag':
      return ['open flag']
    case 'lot_left':
      return ['lot left the session']
    case 'identity':
      return ['lot identity']
    case 'override':
      return ['a value it gave']
    case 'value':
      return ['a value it used']
  }
}

/** What a revision told the session: whose change it was, what it was about and why. */
export function revisionWords(revision: Revision) {
  const { fields, reason, revision_source: source, change_kinds: kinds = ['field'] } = revision
  const what = new Set(kinds.flatMap((kind) => changeWords(kind, fields)))
  return `The app told the session about ${whose(source)} (${[...what].join(', ')}): ${reason}`
}
