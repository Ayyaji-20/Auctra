export const FAILED_RUN_RETRY_SECONDS = 3600

export function failedRunRetrySeconds(scheduleIntervalSeconds: number): number {
  return Math.min(scheduleIntervalSeconds, FAILED_RUN_RETRY_SECONDS)
}
