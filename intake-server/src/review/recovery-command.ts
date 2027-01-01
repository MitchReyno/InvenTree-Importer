/** The command a recovery dispatch queues, as the runner checks it. */
export const RECOVERY_KIND = 'recover'

/** The queue every manual dispatch's command is delivered on, recovery included. */
export const DISPATCH_QUEUE = 'bench-apply'

export function recoveryWorkflowId(dispatchId: string) {
  return `manual-recovery:${dispatchId}`
}
