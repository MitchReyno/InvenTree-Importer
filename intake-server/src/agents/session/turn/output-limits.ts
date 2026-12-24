import {
  DEFAULT_LIMITS,
  HOST_SESSION_LIMITS,
  TOOL_SESSION_LIMITS,
  type ChildLimits,
} from '#/agents/child/child.ts'
import type { NativeAgentHost } from '#/agents/environment.ts'

type Host = Pick<NativeAgentHost, 'guest'>

/** What a Claude session may print: it repeats each tool result, inline images included. */
export function claudeLimits(host: Host): ChildLimits {
  return host.guest ? TOOL_SESSION_LIMITS : HOST_SESSION_LIMITS
}

/** A Codex session on the VM views its images by path; on the host tool results carry them. */
export function codexLimits(host: Host): ChildLimits {
  return host.guest ? DEFAULT_LIMITS : HOST_SESSION_LIMITS
}
