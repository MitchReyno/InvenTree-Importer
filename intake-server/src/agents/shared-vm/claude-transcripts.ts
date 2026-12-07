import { readlink, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { privateDirectory } from '#/agents/environment.ts'

/**
 * Keeps the guest's Claude transcripts under the agent state root. The turn container's
 * `~/.claude` is a tmpfs that ends with the turn, but `--resume` reads the transcript the last
 * turn wrote to `~/.claude/projects`, so that folder is linked to one the guest keeps.
 */
// TODO(KI-061): nothing removes a session's transcript once it can no longer be resumed.
// TODO(KI-062): the folder is in the workspace Codex tool workers also mount.
export async function keepClaudeTranscripts(stateRoot: string, home: string) {
  const transcripts = await privateDirectory(join(stateRoot, 'claude-projects'))
  const projects = join(home, '.claude', 'projects')
  try {
    await symlink(transcripts, projects)
  } catch (error) {
    const linkedAlready = await readlink(projects).then(
      (target) => target === transcripts,
      () => false,
    )
    if (!linkedAlready) {
      throw new Error('claude_transcripts_unavailable', { cause: error })
    }
  }
}
