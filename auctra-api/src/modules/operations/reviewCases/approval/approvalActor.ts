export function eligibleApprovalGroupIds(
  steps: Array<{ groupId: string; status: string; level: number }>,
  actor: { groupIds: string[]; isSuperAdmin: boolean }
) {
  if (steps.length && steps.every((step) => step.status === 'APPROVED'))
    return steps
      .filter(
        (step) => actor.isSuperAdmin || actor.groupIds.includes(step.groupId)
      )
      .map((step) => step.groupId)
  return steps
    .filter(
      (step) =>
        step.status === 'PENDING' &&
        (actor.isSuperAdmin || actor.groupIds.includes(step.groupId)) &&
        steps
          .filter((other) => other.level < step.level)
          .every((other) => other.status === 'APPROVED')
    )
    .map((step) => step.groupId)
}
