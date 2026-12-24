import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export type VmPairingName = 'a' | 'b'

const FIXTURES_ROOT = fileURLToPath(new URL('../fixtures/vm-pairing/', import.meta.url))
const LEAVES = ['bench-coordinator', 'bench-guest'] as const

/**
 * Copies a committed test-only pairing (`a` or `b`) under `root`: `ca.pem`, plus
 * `bench-coordinator/` and `bench-guest/`, each with its key, certificate and the shared CA.
 */
export async function pairedCertificates(root: string, pairing: VmPairingName = 'a') {
  const source = join(FIXTURES_ROOT, pairing)
  const caSource = join(source, 'ca.pem')
  await mkdir(root, { recursive: true })
  await copyFile(caSource, join(root, 'ca.pem'))
  for (const name of LEAVES) {
    const destDir = join(root, name)
    await mkdir(destDir, { recursive: true })
    await Promise.all([
      copyFile(caSource, join(destDir, 'ca.pem')),
      copyFile(join(source, name, 'cert.pem'), join(destDir, 'cert.pem')),
      copyFile(join(source, name, 'key.pem'), join(destDir, 'key.pem')),
    ])
  }
}
