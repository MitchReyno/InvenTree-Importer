import type { SessionProfileId } from '#/processing/sessions/session-policy.ts'
import { createHmac } from 'node:crypto'
import type { CaptureBinding } from '#/capture/model.ts'
import { MIN_CHANNEL_SECRET_BYTES } from '#/processing/limits.ts'
import { fail } from '#/processing/model.ts'

export interface ProcessingConfig extends CaptureBinding {
  /** Separate private runner-channel root, never a target/provider credential or DTO. */
  channelSecret: string
  /** Every profile runs agent sessions; `processingConfig` refuses any other ID. */
  profileId: SessionProfileId
  /**
   * `bridge` seals `/6` inputs for tests; no process can be configured with it.
   * TODO(BI-011): remove it with the `/6` inputs.
   */
  syntheticRoute?: 'local' | 'bridge'
}

/** Whether a private runner channel secret is configured; attempts can't be sealed without one. */
export function processingChannelConfigured(config: Pick<ProcessingConfig, 'channelSecret'>) {
  return Buffer.byteLength(config.channelSecret) >= MIN_CHANNEL_SECRET_BYTES
}

export function channelToken(config: ProcessingConfig, attemptId: string): string {
  if (!processingChannelConfigured(config)) {
    fail('processing_channel_unconfigured', 503)
  }
  return createHmac('sha256', config.channelSecret)
    .update(`processing-channel/1:${attemptId}`)
    .digest('hex')
}
