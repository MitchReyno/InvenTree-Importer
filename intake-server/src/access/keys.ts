import { registerSecret } from '#/redaction/secrets.ts'
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto'

const NONCE_BYTES = 12
const TAG_BYTES = 16
const KEY_ID_BYTES = 16
/** The size of the key file's secret, and of each key made from it. */
export const KEY_BYTES = 32

/** The InvenTree tokens a session holds. */
export interface SessionTokens {
  accessToken: string
  refreshToken: string
}

/** Everything made from the key file: one key per use, so none can stand in for another. */
export interface SessionKeys {
  /** Names the key file without revealing it, so sessions made with another are recognised. */
  id: Buffer
  seal(tokens: SessionTokens, idHash: Buffer): Buffer
  /** The tokens, or undefined when they weren't sealed by this key for this session. */
  open(sealed: Buffer, idHash: Buffer): SessionTokens | undefined
  csrfToken(sessionId: string): string
}

export function sessionKeys(secret: Buffer): SessionKeys {
  const derived = (use: string, bytes = KEY_BYTES) =>
    Buffer.from(hkdfSync('sha256', secret, '', `bench-intake/session/${use}/1`, bytes))

  const sealing = derived('tokens')
  const csrf = derived('csrf')

  return {
    id: derived('key-id', KEY_ID_BYTES),

    seal(tokens, idHash) {
      const nonce = randomBytes(NONCE_BYTES)
      const cipher = createCipheriv('aes-256-gcm', sealing, nonce).setAAD(idHash)
      const text = JSON.stringify([tokens.accessToken, tokens.refreshToken])
      const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
      return Buffer.concat([nonce, cipher.getAuthTag(), sealed])
    },

    open(sealed, idHash) {
      const nonce = sealed.subarray(0, NONCE_BYTES)
      const tag = sealed.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES)
      const body = sealed.subarray(NONCE_BYTES + TAG_BYTES)
      let text: string
      try {
        const decipher = createDecipheriv('aes-256-gcm', sealing, nonce, {
          authTagLength: TAG_BYTES,
        })
        decipher.setAAD(idHash).setAuthTag(tag)
        text = Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
      } catch {
        return undefined
      }
      // Authenticated, so it is what `seal` wrote.
      const [accessToken, refreshToken] = JSON.parse(text) as [string, string]
      return {
        accessToken: registerSecret(accessToken, 'access token'),
        refreshToken: registerSecret(refreshToken, 'refresh token'),
      }
    },

    csrfToken: (sessionId) => createHmac('sha256', csrf).update(sessionId).digest('hex'),
  }
}
