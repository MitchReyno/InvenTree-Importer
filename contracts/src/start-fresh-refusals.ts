/** Why Start fresh would be refused now: every refusal `replaceSession` makes before its first write. */
export const START_FRESH_REFUSALS = [
  'batch_archived',
  'subject_retired',
  'media_not_ready',
  'media_input_capacity',
  'session_not_replaceable',
  'session_reap_pending',
  'identity_waiting',
  'match_waiting',
  'agent_profile_retired',
  'unsupported_processing_stage',
  'agent_settings_required',
  'retained_evidence_required',
  'unsupported_processing_input',
  'processing_input_capacity',
  'processing_channel_unconfigured',
] as const
export type StartFreshRefusal = (typeof START_FRESH_REFUSALS)[number]

/**
 * Why Start fresh is refused now, in the operator's words. Each must be true for every state the
 * server gives its code for.
 */
export const START_FRESH_REFUSAL_TEXT: Record<StartFreshRefusal, string> = {
  batch_archived: 'The batch is archived. Press Resume archived batch to start a fresh session.',
  subject_retired: 'This lot was retired, so its session can’t start again.',
  media_not_ready:
    'A photo or document this lot uses isn’t ready. Wait for it if it is still being prepared; replace or unlink it in Capture if it couldn’t be read.',
  media_input_capacity:
    'There are more photos, documents or notes here than one session can take. Remove some photos or documents first. If the notes are long, shortening them may be enough.',
  session_not_replaceable: 'Only a failed, stopped or interrupted session can start fresh.',
  session_reap_pending:
    'An earlier attempt still holds its slot until its process is confirmed stopped.',
  identity_waiting: 'The lot’s identity is being revised; wait for that to finish.',
  match_waiting: 'Match doesn’t let this lot’s work start now. Check what Match says for the lot.',
  agent_profile_retired: 'This step’s agent profile has been retired.',
  unsupported_processing_stage: 'This step can’t run as an agent session.',
  agent_settings_required:
    'No agent that is switched on is chosen for this step. Check Agent settings.',
  retained_evidence_required:
    'The lot has no photo or note left to work from. Add one in Capture first.',
  unsupported_processing_input:
    'The lot’s inputs include something sessions can’t take, such as a selected Part attachment.',
  processing_input_capacity:
    'The session’s new input would be larger than one session allows. Shorten long notes, or remove some photos or documents, first.',
  processing_channel_unconfigured:
    'Processing setup is required: no private runner channel is configured.',
}
