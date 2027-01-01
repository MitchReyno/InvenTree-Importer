import { CLIENT_SECRET_FILE, loadClientSecret } from '#/access/secret-files.ts'
import { writeOwnerOnlyFile } from '#/inventory/credential-store.ts'
import { registerSecret } from '#/redaction/secrets.ts'
import { readLocalSignInClient } from './local-inventree.ts'

/**
 * Puts the local InvenTree's client secret in the app's own secrets directory and returns its
 * client ID. A reset InvenTree has a new client, so a different secret there is replaced.
 */
export async function provideLocalSignIn(
  env: Record<string, string | undefined>,
  secretsDir: string,
) {
  const { clientId, clientSecret } = await readLocalSignInClient(env)
  registerSecret(clientSecret, 'client secret')
  if ((await loadClientSecret(secretsDir)) !== clientSecret) {
    await writeOwnerOnlyFile(secretsDir, CLIENT_SECRET_FILE, clientSecret)
  }
  return clientId
}
