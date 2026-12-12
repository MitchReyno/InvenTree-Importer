import { registerHooks } from 'node:module'

/** Models the earlier build's refusal when it encounters an actor with a drain fence. */
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/src/agents/drain-build.ts')) {
      return {
        format: 'module',
        source: 'export const VM_AGENT_DRAIN_ENABLED = false\n',
        shortCircuit: true,
      }
    }
    return nextLoad(url, context)
  },
})
