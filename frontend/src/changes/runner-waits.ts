import { supportedInventreeText, type ManualRunDto } from '@invimport/contracts'
import { PROMISES } from '#/changes/promises'
import { approvalDestination, type ApprovalTarget } from '#/header/approval-target'

/** What the runner’s check doesn’t pass on, for a round or for its provenance files. */
export type WaitReason = NonNullable<ManualRunDto['dispatch_waiting']>

/** What waits: the round, a request on a round that needs checking, or a round’s files. */
type Waits = 'round' | 'request' | 'files'

const WORDS: Record<Waits, { sent: string; starts: string; started: string }> = {
  round: { sent: 'this round', starts: 'starts the round', started: 'The round starts' },
  request: { sent: 'this request', starts: 'starts the request', started: 'The request starts' },
  files: { sent: 'these files', starts: 'sends them', started: 'They are sent' },
}

interface Waiting {
  waits: Waits
  writesTo?: ApprovalTarget
  capability: ManualRunDto['capability']
}

const REASONS: Record<WaitReason, (waiting: Waiting) => string> = {
  server_version_unsupported: ({ waits, writesTo, capability }) => {
    const { sent, starts } = WORDS[waits]
    const destination = approvalDestination(writesTo)
    const supported = supportedInventreeText(capability ?? '')
    return `${destination} runs a version ${sent} can’t be sent to, so nothing is sent. ${supported ? `It needs ${supported}. ` : ''}${PROMISES.check_passed(starts, `${destination} runs a supported version`)}`
  },
  server_version_unreadable: ({ waits, writesTo }) => {
    const destination = approvalDestination(writesTo)
    return `The runner couldn’t confirm which version ${destination} runs, so nothing is sent. Possible causes: ${destination} isn’t answering, or its reply couldn’t be read. ${PROMISES.check_passed(WORDS[waits].starts, 'the check passes')}`
  },
  writer_identity_changed: ({ waits, writesTo }) => {
    const writer = writesTo?.writer ?? 'the designated writer'
    return `The runner’s InvenTree token didn’t identify as ${writer}, so nothing is sent. ${PROMISES.check_restarted(WORDS[waits].started, writer)}`
  },
  writer_identity_unreadable: ({ waits, writesTo }) => {
    const destination = approvalDestination(writesTo)
    return `The runner couldn’t confirm with ${destination} whose token it holds, so nothing is sent. Possible causes: ${destination} isn’t answering, it refused the token, or its reply couldn’t be read. ${PROMISES.check_passed(WORDS[waits].starts, 'the check passes; a new token takes effect when the runner restarts')}`
  },
}

/** Why nothing is sent while the runner’s check doesn’t pass, and what ends the wait. */
export const waitReason = (reason: WaitReason, waiting: Waiting) => REASONS[reason](waiting)

const CHECKS: Record<WaitReason, string> = {
  server_version_unsupported: 'server version check',
  server_version_unreadable: 'server version check',
  writer_identity_changed: 'writer check',
  writer_identity_unreadable: 'writer check',
}

/** The check a wait is on, for a status line and the strip. */
export const waitingFor = (reason: WaitReason) => CHECKS[reason]
