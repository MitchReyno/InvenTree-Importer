import '#/time/install.ts'
import { processingConfig } from '#/config.ts'
import { startWeb } from '#/main.ts'
import type { SessionProfileId } from '#/processing/sessions/session-policy.ts'

// The web process with no Processing profile, so preparation has no Match step: the fixtures
// `manualProcess` starts test what follows it. The environment can't configure this.
startWeb((config, env) => ({
  ...processingConfig(config, env),
  profileId: undefined as unknown as SessionProfileId,
}))
