import '#/time/install.ts'
import { processingConfig } from '#/config.ts'
import { startWeb } from '#/main.ts'

// The web process sealing `/6` inputs, for the fixtures `manualProcess` starts. The environment
// refuses this route.
// TODO(BI-011): remove with the `/6` inputs.
startWeb((config, env) => ({ ...processingConfig(config, env), syntheticRoute: 'bridge' }))
