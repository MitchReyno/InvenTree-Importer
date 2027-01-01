import { assert, describe, expect, test } from 'vitest'
import { MIN_CHANNEL_SECRET_BYTES } from '#/processing/limits.ts'
import {
  channelToken,
  processingChannelConfigured,
  type ProcessingConfig,
} from './attempts.service.ts'

const config = (channelSecret: string) => ({ channelSecret }) as ProcessingConfig
const secret = 's'.repeat(MIN_CHANNEL_SECRET_BYTES)

describe('attempts.service', () => {
  test('each attempt has its own channel token, which changes with the secret', () => {
    const token = channelToken(config(secret), 'attempt-1')

    assert.match(token, /^[0-9a-f]{64}$/)
    assert.strictEqual(channelToken(config(secret), 'attempt-1'), token)
    assert.notStrictEqual(channelToken(config(secret), 'attempt-2'), token)
    assert.notStrictEqual(channelToken(config(`${secret}t`), 'attempt-1'), token)
  })

  test('no token is made from a secret too short to protect it', () => {
    const short = config(secret.slice(1))

    assert.isTrue(processingChannelConfigured(config(secret)))
    assert.isFalse(processingChannelConfigured(short))
    expect(() => channelToken(short, 'attempt-1')).toThrow(
      expect.objectContaining({ code: 'processing_channel_unconfigured', statusCode: 503 }),
    )
  })
})
