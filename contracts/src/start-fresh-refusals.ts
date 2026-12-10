/** Why Start fresh would be refused now: every refusal `replaceSession` makes before its first write. */
export const START_FRESH_REFUSALS = [
  'unsupported_processing_profile',
  'batch_archived',
  'subject_retired',
  'media_not_ready',
  'media_input_capacity',
  'session_not_replaceable',
  'session_reap_pending',
  'inventory_waiting',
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

/** Why Start fresh is refused now, in the operator's words. */
export const START_FRESH_REFUSAL_TEXT: Record<StartFreshRefusal, string> = {
  unsupported_processing_profile: 'This server’s processing profile doesn’t run agent sessions.',
  batch_archived: 'The batch is archived. Press Resume archived batch to start a fresh session.',
  subject_retired: 'This lot was retired, so its session can’t start again.',
  media_not_ready: 'Photos linked to this lot are still being prepared.',
  media_input_capacity: 'The lot has more photo versions than one session can take.',
  session_not_replaceable: 'Only a failed, stopped or interrupted session can start fresh.',
  session_reap_pending:
    'An earlier attempt still holds its slot until its process is confirmed stopped.',
  inventory_waiting: 'Inventory waits until Research and Images have current results.',
  identity_waiting: 'The lot’s identity is being revised; wait for that to finish.',
  match_waiting: 'Match is still searching or waiting for your answer for this lot.',
  agent_profile_retired: 'This step’s agent profile has been retired.',
  unsupported_processing_stage: 'This step can’t run as an agent session.',
  agent_settings_required: 'No agent is chosen for this step. Choose one in Agent settings.',
  retained_evidence_required:
    'The lot has no photo or note left to work from. Add one in Capture first.',
  unsupported_processing_input:
    'The lot’s inputs include something sessions can’t take, such as a selected Part attachment.',
  processing_input_capacity: 'The session’s new input would be larger than one session allows.',
  processing_channel_unconfigured:
    'Processing setup is required: no private runner channel is configured.',
}
