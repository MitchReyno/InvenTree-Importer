/**
 * Whether this build may drain `shared-vm-agent/3` for the cutover. False until the switch-on
 * build: until then a start with `INTAKE_VM_AGENT_DRAIN=true` refuses and writes no fence, and no
 * start runs the drain's admission check.
 */
export const VM_AGENT_DRAIN_ENABLED = false
