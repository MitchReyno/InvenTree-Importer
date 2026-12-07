/**
 * A process group ID that is safe to signal. `process.kill(-group)` with 0 signals the caller's own
 * group and with 1 every process the user may signal, so anything but a group ID above 1 is refused.
 */
export function checkedProcessGroup(group: number | undefined): number {
  if (group === undefined || !Number.isSafeInteger(group) || group <= 1) {
    throw new Error('process_group_required')
  }
  return group
}

/**
 * Kills a process group that may already have ended. macOS can answer EPERM while a killed group's
 * last members wait to be reaped, so that also counts as ended.
 */
export function killProcessGroup(group: number) {
  const checked = checkedProcessGroup(group)
  try {
    process.kill(-checked, 'SIGKILL')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ESRCH' && code !== 'EPERM') {
      throw error
    }
  }
}

/** Whether any member of a process group is still running or is a zombie waiting to be reaped. */
export function processGroupAlive(group: number) {
  const checked = checkedProcessGroup(group)
  try {
    process.kill(-checked, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}
