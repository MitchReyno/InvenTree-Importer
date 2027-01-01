# Capability delta

## REMOVED Requirements

### Requirement: Operator reap check

**Reason**: `pnpm dev` runs the same held-capacity check when it starts, so a second command for it is not needed.

**Migration**: Run `pnpm dev`. It releases each slot confirmed gone, and stops with `agent_reap_confirmation_required` and a reason for each slot it can't confirm.
