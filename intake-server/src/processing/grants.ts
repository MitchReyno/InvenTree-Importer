import type { Pool } from 'pg'
import { grantCaptureAgentWrites, grantCaptureInputLocks } from '#/capture/grants.ts'
import { grantProjection } from '#/operations/grants.ts'
import { grantMedia } from '#/media/grants.ts'
import { log } from '#/events/log.ts'

/** What provisioning could not do, for its caller to record. */
export interface ProcessingGrantOutcome {
  /** The runner's parameter-logging limits were refused for want of superuser; the error. */
  parameterLoggingUnset?: unknown
}

/** Records what a processing grant could not do on the provisioner's log. */
export function reportProcessingGrant(role: string, outcome: ProcessingGrantOutcome) {
  if (outcome.parameterLoggingUnset !== undefined) {
    log.warn({
      event: 'raw_output_parameter_logging_unset',
      database_role: role,
      error: outcome.parameterLoggingUnset,
    })
  }
}

/** Provisioning only. No runner role can manufacture a human answer or input. */
export async function grantProcessing(
  pool: Pool,
  role: string,
  purpose: 'api' | 'runner' = 'api',
): Promise<ProcessingGrantOutcome> {
  if (!/^intake_[a-z0-9_]{1,55}$/.test(role)) {
    throw new Error('invalid_runtime_role')
  }
  await pool.query(`GRANT SELECT ON agent_attempt_credential,agent_credential_owner,agent_credential_hold,agent_credential_check_list,agent_credential_in_use,agent_credential_observed_default,
    schema_migration,agent_settings,agent_provider_settings,agent_session,
    agent_session_outbox,agent_session_inbox,agent_session_cursor,agent_session_ack,agent_slot,agent_session_failure,processing_proposal_stale,processing_proposal_link,
    agent_batch_pause,processing_question_replacement,processing_question_figure,processing_figure_render,
    processing_stage_instructions,processing_stage_guide,processing_input_page,processing_brief_view,agent_session_inbox_withdrawal,
    agent_session_inbox_release,agent_session_inbox_handover,agent_session_resume,processing_question_basis,processing_identity_basis,agent_model_catalog,agent_vm_model_catalog,
    processing_lot_flag,processing_question_closure,processing_proposal_image,processing_proposal_figure,processing_match,processing_match_search,processing_match_outcome,
    processing_match_question,processing_match_answer,processing_identity_work,
    processing_identity_work_settlement,processing_attempt_mode,processing_proposal_match,processing_proposal_kept,
    processing_match_own_part,agent_session_lineage,processing_attempt_lot,processing_lot_group,processing_lot_work,processing_lot_restart,processing_group_control_cursor TO ${role};
    -- A group's inbox appends lock its lineage row, which FOR UPDATE needs an UPDATE privilege
    -- for; the row itself is immutable. A lot's part in a group ends without its attempt ending.
    GRANT UPDATE(created_at) ON agent_session_lineage TO ${role};
    GRANT UPDATE(state,ended_at) ON processing_attempt_lot TO ${role};
    -- Claims, Start and queue scans compare each lot's Capture binding with Match's.
    GRANT EXECUTE ON FUNCTION processing_match_binding(uuid) TO ${role};
    GRANT EXECUTE ON FUNCTION processing_match_part_identifiers(jsonb) TO ${role};`)
  if (purpose === 'api') {
    // Match runs its searches and records outcomes, questions and answers in the API; its
    // import reference lookup, and Records, read what rounds did from the execution journal.
    await pool.query(`GRANT INSERT, UPDATE(search_generation,settled_generation,outcome_revision,state,waits,
        identity_bytes,binding,question_id,updated_at,identity_revision,identity_content_digest) ON processing_match TO ${role};
      GRANT INSERT, UPDATE(settlement,result_bytes,result_digest,settled_at,attempts,retry_after) ON processing_match_search TO ${role};
      GRANT INSERT ON processing_match_outcome,processing_match_question,processing_match_answer TO ${role};
      -- Confirming a lot's own proposed Part keeps the binding Match searched.
      GRANT INSERT ON processing_match_own_part TO ${role};
      GRANT UPDATE(state,closed_at) ON processing_match_question TO ${role};
      GRANT SELECT ON agent_session_raw_output TO ${role};
      GRANT SELECT ON executor_operation,executor_run,executor_guard,executor_approval,executor_intent,executor_result,executor_effect,
        executor_supported_operation,executor_supported_intent,executor_supported_result,executor_supported_effect,
        executor_supported_assessment,executor_supported_conflict,executor_supported_recovery,
        executor_part_identity,executor_record_identity,manual_preparation,manual_list_read_intent,manual_list_read_result TO ${role};`)
    // Operators queue inbox items and mark proposals stale by correction; agents write the outbox.
    await pool.query(
      `GRANT USAGE ON SEQUENCE agent_token_check_order TO ${role};
      GRANT SELECT,INSERT,UPDATE ON agent_token_check TO ${role};
      GRANT INSERT,UPDATE ON agent_credential_hold,agent_credential_in_use TO ${role};
      -- A save publishes the list its adopted hold's check read; every later read is the worker's.
      GRANT INSERT(provider,authentication,version_id,models,source,read_at,refresh_requested_at),
        UPDATE(models,source,read_at,refresh_requested_at) ON agent_vm_model_catalog TO ${role};
      GRANT INSERT ON agent_settings,agent_provider_settings,agent_session,agent_session_inbox,processing_proposal_stale TO ${role};
      -- Ungrouping withdraws a group's pending instruction items from stage sessions.
      GRANT INSERT ON agent_session_inbox_withdrawal TO ${role};
      -- Start fresh moves unread named chat to its replacement, or on to a newer queue entry.
      GRANT INSERT, UPDATE(queue_generation) ON agent_session_inbox_handover TO ${role};
      -- The API answers sessions' catalogue lookups; the runner asks, and gives up on, its own.
      GRANT SELECT, UPDATE(state,settled_at,matches,total,observation_id,template_observation_id) ON agent_catalogue_lookup TO ${role};
      GRANT INSERT, DELETE ON agent_batch_pause TO ${role};
      GRANT UPDATE(revision,session_concurrency,default_provider,
        stage_selections,stage_instructions,new_batch_instructions,part_description_style,auto_tags_default,
        web_public_pages,web_prefer_datasheets,receipts_pruned_through,research_lots_per_session,
        images_lots_per_session,low_confidence,important_fields) ON agent_settings TO ${role};
      GRANT UPDATE(enabled,authentication,default_model,default_effort) ON agent_provider_settings TO ${role};
      -- Save receipts: written with each save, pruned by later saves, never rewritten.
      GRANT SELECT, INSERT, DELETE ON agent_settings_save_receipt TO ${role};
      -- The model catalogue is the worker's; the API may only request a read.
      GRANT EXECUTE ON FUNCTION request_model_catalog_refresh(uuid,uuid,uuid,text,text) TO ${role};`,
    )
  } else {
    await pool.query(
      `GRANT UPDATE(started_at,finished_at,native_session_id,actual_model,sent_effort,progress,
        session_state,session_lineage_id,capability_sha256,turn_count,queued_since,startup_timeouts,crashed_turns) ON agent_session TO ${role};
      GRANT INSERT ON agent_session_failure,agent_session_outbox,processing_proposal_stale TO ${role};
      GRANT SELECT, INSERT(id,attempt_id,batch_id,actor_id,target_id,target_context_id,model,query,pk,category,expires_at),
        UPDATE(state,settled_at) ON agent_catalogue_lookup TO ${role};
      -- Without actor_id the runner can write system notices only, never operator chat or answers.
      GRANT INSERT(id,session_lineage_id,seq,kind,payload,idempotency_key) ON agent_session_inbox TO ${role};
      GRANT INSERT, UPDATE(acked_seq,acked_at) ON agent_session_cursor TO ${role};
      GRANT INSERT, UPDATE(acked_seq) ON processing_group_control_cursor TO ${role};
      -- Group instructions given to a session, and the state each wake left.
      GRANT INSERT ON agent_session_inbox_release TO ${role};
      GRANT INSERT, UPDATE(from_state), DELETE ON agent_session_resume TO ${role};
      -- Each cursor advance is logged. An ask may close the question it replaces, and a session its own.
      GRANT INSERT ON agent_session_ack,processing_question_replacement,processing_question_closure TO ${role};
      -- A stage ask keeps the evidence and conflict it names, for the next ask to compare.
      GRANT INSERT ON processing_question_basis TO ${role};
      -- A repeated ask can mark the open question it matched as blocking approval.
      GRANT UPDATE(blocks_approval) ON processing_question TO ${role};
      -- A session raises flags and withdraws its own; only the operator's role names a resolver.
      GRANT INSERT, UPDATE(state,closed_at) ON processing_lot_flag TO ${role};
      -- A stable identity keeps the lot as it saw it, for the claim and Review gate.
      GRANT INSERT ON processing_identity_basis TO ${role};
      -- An ask stores its figures and their render requests; the media consumer renders them.
      GRANT INSERT ON processing_question_figure,processing_figure_render TO ${role};
      -- An Images proposal stores its crops and their render requests, for the Images step.
      GRANT INSERT ON processing_proposal_image TO ${role};
      -- An Examine record stores its field-question figures and their render requests.
      GRANT INSERT ON processing_proposal_figure TO ${role};
      -- Research's amendments and match notes are recorded under the lot's Match lock (FOR UPDATE
      -- needs an UPDATE privilege; updated_at is a hint) for the writer loop to apply.
      GRANT UPDATE(updated_at) ON processing_match TO ${role};
      GRANT INSERT ON processing_identity_work,processing_proposal_match,processing_proposal_kept TO ${role};
      -- A session's acknowledged match item sets its mode; a turn in that mode marks it continued.
      GRANT INSERT, UPDATE(continued) ON processing_attempt_mode TO ${role};
      -- A preview asked again is kept a day from then.
      GRANT UPDATE(requested_at) ON processing_figure_render TO ${role};
      GRANT INSERT, UPDATE, DELETE ON agent_slot TO ${role};
      -- A brief's current views, kept per attempt within a bound.
      GRANT INSERT, DELETE, UPDATE(read_at) ON processing_brief_view TO ${role};
      -- Each provider's model list as this worker reads it.
      GRANT USAGE ON SEQUENCE agent_credential_observer TO ${role};
      GRANT DELETE ON agent_credential_hold TO ${role};
      GRANT INSERT, DELETE, UPDATE (outcome, outcome_at) ON agent_attempt_credential TO ${role};
      GRANT INSERT, UPDATE ON agent_credential_hold,agent_credential_observed_default TO ${role};
      GRANT INSERT, UPDATE, DELETE ON agent_vm_model_catalog TO ${role};
      GRANT INSERT, DELETE ON agent_credential_check_list TO ${role};
      GRANT INSERT, UPDATE ON agent_model_catalog TO ${role};
      -- Raw output records: stored and swept by key and age, their text never read back.
      GRANT INSERT, DELETE, SELECT(attempt_id,turn_count,captured_at) ON agent_session_raw_output TO ${role};`,
    )
  }
  await pool.query(`GRANT SELECT ON processing_profile,processing_input,processing_job,processing_attempt,
    processing_message,processing_proposal,processing_question,processing_answer,processing_transition TO ${role};
    GRANT INSERT ON processing_message,processing_proposal,processing_proposal_link,processing_question TO ${role};
    GRANT UPDATE(state,revision) ON processing_job TO ${role};
    GRANT UPDATE(state,last_sequence) ON processing_attempt TO ${role};
    GRANT UPDATE(state,revision) ON processing_question TO ${role};`)
  if (purpose === 'api') {
    await grantMedia(pool, role, 'processing')
    await pool.query(`GRANT UPDATE(state,closed_at,resolved_by,reason) ON processing_lot_flag TO ${role};
      GRANT INSERT ON processing_input,processing_input_page,processing_job,processing_attempt,processing_answer TO ${role};
      GRANT UPDATE(current_attempt_id,unclaimed_since,queue_generation,retry_match,step_instructions) ON processing_job TO ${role};
      GRANT INSERT ON processing_lot_restart TO ${role};
      -- FOR UPDATE on the actor's lane row needs an UPDATE privilege; the row itself is immutable.
      GRANT SELECT, INSERT, UPDATE(actor_id) ON processing_lane TO ${role};`)
  } else {
    // Only the API's commands take the lane lock; earlier builds granted it here too.
    await pool.query(`REVOKE ALL ON processing_lane FROM ${role}`)
    await grantCaptureInputLocks(pool, role)
    await grantMedia(pool, role, 'processing-reader')
    // Reading the owning capture projection and publishing its stream grants no selection write.
    await pool.query(`GRANT SELECT ON operator,target,target_context,command,outbox,ui_stream,ui_event,
      capture_source,capture_batch,capture_subject,capture_part,capture_lot,capture_note,capture_observation,capture_selection,capture_revision,
      capture_evidence_observation,capture_lot_evidence_observation,capture_lot_retirement,capture_instruction TO ${role};
      GRANT INSERT ON ui_event TO ${role}; GRANT UPDATE(head) ON ui_stream TO ${role};
      GRANT UPDATE(delivery_attempts,acked_at,conflict_code) ON outbox TO ${role};
      GRANT UPDATE(revision) ON capture_batch TO ${role};`)
    // PostgreSQL SELECT FOR UPDATE requires UPDATE privilege on at least one column.
    // An unchanged revision column is enough; human title/archive/selection remain denied.
    return restrictParameterLogging(pool, role)
  }
  return {}
}

/**
 * Keeps the runner role's bound values out of the server log, so a stored raw output record can't
 * reach it. Last, and apart from the grants: `log_parameter_max_length` is a superuser setting, so
 * a provisioner without that right still grants everything else, and the store, which checks both
 * limits on every connection, stores nothing until a superuser sets them.
 */
async function restrictParameterLogging(pool: Pool, role: string): Promise<ProcessingGrantOutcome> {
  try {
    await pool.query(`ALTER ROLE ${role} SET log_parameter_max_length = 0;
      ALTER ROLE ${role} SET log_parameter_max_length_on_error = 0;`)
  } catch (error) {
    if ((error as { code?: unknown }).code !== '42501') {
      throw error
    }
    return { parameterLoggingUnset: error }
  }
  return {}
}

/**
 * The Examine lead session's own role: draft capture writes plus the session's Processing results.
 * It inherits nothing from the runner, which keeps its denial of capture and command writes.
 */
export async function grantAgentWriter(pool: Pool, role: string) {
  if (!/^intake_[a-z0-9_]{1,55}$/.test(role)) {
    throw new Error('invalid_runtime_role')
  }
  await grantProjection(pool, role)
  await grantCaptureAgentWrites(pool, role)
  await grantMedia(pool, role, 'processing')
  await pool.query(`REVOKE ALL ON processing_lane FROM ${role}`)
  await pool.query(`GRANT SELECT ON schema_migration,command,agent_settings,agent_provider_settings,agent_session,agent_session_outbox,
      agent_session_inbox,agent_session_cursor,agent_session_ack,agent_slot,processing_proposal_stale,processing_proposal_link,processing_profile,processing_input,
      processing_job,processing_attempt,processing_message,processing_proposal,
      processing_question,processing_answer,processing_transition,agent_batch_pause,processing_question_replacement,processing_question_closure,processing_lot_flag,
      processing_question_figure,processing_figure_render,processing_stage_instructions,processing_stage_guide,processing_input_page,
      processing_brief_view,agent_session_inbox_withdrawal,
      agent_session_inbox_release,agent_session_inbox_handover,processing_question_basis,processing_identity_basis,processing_proposal_image,
      processing_proposal_figure,processing_match,processing_match_search,processing_match_outcome,processing_match_question,
      processing_match_answer,
      processing_identity_work,processing_identity_work_settlement,processing_attempt_mode,
      processing_proposal_match,processing_proposal_kept,processing_match_own_part,agent_session_lineage,processing_attempt_lot,processing_lot_group,processing_lot_work,processing_lot_restart,processing_group_control_cursor TO ${role};
    -- The lot-group claim seals a group, its lineage and memberships; a lot leaves a group by its
    -- membership, and a requeued lot waits unclaimed again.
    GRANT INSERT ON agent_session_lineage,processing_attempt_lot,processing_lot_group TO ${role};
    GRANT UPDATE(created_at) ON agent_session_lineage TO ${role};
    GRANT UPDATE(state,ended_at) ON processing_attempt_lot TO ${role};
    -- The claim names the session a restarted lot's moved chat goes to.
    GRANT UPDATE(to_attempt_id,queue_generation) ON agent_session_inbox_handover TO ${role};
    GRANT UPDATE(unclaimed_since,queue_generation,retry_match,step_instructions) ON processing_job TO ${role};
    -- A stable Examine identity requests its Match search; the API runs it.
    GRANT INSERT, UPDATE(search_generation,identity_bytes,binding,updated_at,identity_revision,identity_content_digest) ON processing_match TO ${role};
    GRANT INSERT ON processing_match_search TO ${role};
    -- The writer loop merges Research's amendments and records how each settled; an unresolved
    -- or replacing amendment opens a match question with no remote search.
    GRANT INSERT ON processing_identity_work_settlement TO ${role};
    GRANT UPDATE(settled_generation,outcome_revision,state,waits,question_id) ON processing_match TO ${role};
    GRANT UPDATE(settlement,result_bytes,result_digest,settled_at) ON processing_match_search TO ${role};
    GRANT INSERT ON processing_match_question TO ${role};
    -- Earlier builds granted its binding here too.
    REVOKE UPDATE(binding) ON processing_match_question FROM ${role};
    GRANT UPDATE(state,closed_at) ON processing_match_question TO ${role};
    GRANT EXECUTE ON FUNCTION processing_match_binding(uuid) TO ${role};
    GRANT EXECUTE ON FUNCTION processing_match_part_identifiers(jsonb) TO ${role};
    GRANT INSERT ON processing_proposal,processing_proposal_link,processing_proposal_stale,processing_message,agent_session_outbox,
      processing_question,processing_question_figure,processing_figure_render,processing_identity_basis,
      processing_proposal_figure TO ${role};
    GRANT UPDATE(state,revision) ON processing_job TO ${role};
    GRANT UPDATE(state,last_sequence) ON processing_attempt TO ${role};
    GRANT UPDATE(state,revision) ON processing_question TO ${role};
    -- FOR UPDATE needs an UPDATE privilege; outbox appends lock the session row to keep their
    -- sequence gap-free. progress is a display hint only.
    GRANT UPDATE(progress) ON agent_session TO ${role};
    -- The Examine trigger creates the lead job and sends new-evidence notices; no actor_id, so
    -- it can never write operator chat or answers.
    GRANT INSERT ON processing_job,processing_attempt,processing_input,processing_input_page,command,outbox,agent_session,agent_session_inbox_withdrawal TO ${role};
    GRANT UPDATE(current_attempt_id) ON processing_job TO ${role};
    GRANT INSERT(id,session_lineage_id,seq,kind,payload,idempotency_key) ON agent_session_inbox TO ${role};`)
}
