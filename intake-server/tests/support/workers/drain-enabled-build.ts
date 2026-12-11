import { registerHooks } from 'node:module'

/**
 * Preloaded (`--import`, after `tsx`) into a child that a process test starts, so the child runs
 * as the switch-on build does: `src/agents/drain-build.ts` loads with `VM_AGENT_DRAIN_ENABLED`
 * true. Every other module loads unchanged, so the real entry point is what runs.
 */
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/src/agents/drain-build.ts')) {
      return {
        format: 'module',
        source: 'export const VM_AGENT_DRAIN_ENABLED = true\n',
        shortCircuit: true,
      }
    }
    return nextLoad(url, context)
  },
})
