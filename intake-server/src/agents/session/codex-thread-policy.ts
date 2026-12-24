import type { AgentSelectionDto } from '@invimport/contracts'
import { record } from '#/agents/child/child.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'

/** A thread's effective policy: no approvals, the session's own sandbox and the chosen provider. */
export function requireCodexThreadPolicy(
  thread: Record<string, unknown>,
  selection: AgentSelectionDto,
  guest = false,
) {
  if (
    thread.approvalPolicy !== 'never' ||
    record(thread.sandbox).type !== (guest ? 'dangerFullAccess' : 'readOnly') ||
    thread.modelProvider !== (selection.authentication === 'api_key' ? 'bench_openai' : 'openai')
  ) {
    throw new NativeSessionError('agent_policy_refused')
  }
}
