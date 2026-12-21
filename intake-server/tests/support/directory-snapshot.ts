import { lstat, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

/** Every entry under `root` with its kind, mode and, for a file, its bytes. */
export async function directorySnapshot(root: string) {
  const entries: Record<string, string> = {}
  for (const name of (await readdir(root, { recursive: true })).sort()) {
    const stat = await lstat(join(root, name))
    const kind = stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other'
    const bytes = stat.isFile() ? (await readFile(join(root, name))).toString('base64') : ''
    entries[name] = `${kind} ${(stat.mode & 0o7777).toString(8)} ${bytes}`
  }
  return entries
}
