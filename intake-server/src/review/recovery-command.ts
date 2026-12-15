/** The command a recovery dispatch queues, as the runner checks it. */
export const RECOVERY_KIND = 'recover'

export const RECOVERY_QUEUE = 'bench-apply'

export function recoveryWorkflowId(dispatchId: string) {
  return `manual-recovery:${dispatchId}`
}
