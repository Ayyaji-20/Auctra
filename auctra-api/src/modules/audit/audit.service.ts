import type { AuditActorType, Prisma } from '@prisma/client'
import type { DbClient } from '../../infra/db'
import { createAuditEvent, createAuditEvents } from '../../dao/auditEvent.dao'
import type {
  AuditAction,
  AuditTargetType
} from '../../interfaces/audit.interface'

export type RecordAuditEventInput = {
  actorType: AuditActorType
  actorUserId?: string | null
  actorScraperId?: string | null
  action: AuditAction
  targetType: AuditTargetType
  targetId: string
  requestId: string
  beforeData?: Prisma.InputJsonValue
  afterData?: Prisma.InputJsonValue
  reasonCode?: string | null
  reasonNote?: string | null
}

export async function recordAuditEvent(
  db: DbClient,
  input: RecordAuditEventInput
): Promise<void> {
  await createAuditEvent(db, {
    actorType: input.actorType,
    actorUserId: input.actorUserId ?? null,
    actorScraperId: input.actorScraperId ?? null,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    requestId: input.requestId,
    beforeData: input.beforeData,
    afterData: input.afterData,
    reasonCode: input.reasonCode ?? null,
    reasonNote: input.reasonNote ?? null
  })
}

/** A staff action from an API request; the actor comes from `requestActor(request)`. */
export function humanAuditEvent(
  actor: { userId: string; requestId: string },
  event: Pick<
    RecordAuditEventInput,
    'action' | 'targetType' | 'targetId' | 'beforeData' | 'afterData'
  >
): RecordAuditEventInput {
  return {
    actorType: 'HUMAN',
    actorUserId: actor.userId,
    requestId: actor.requestId,
    ...event
  }
}

export async function recordAuditEvents(
  db: DbClient,
  inputs: RecordAuditEventInput[]
): Promise<void> {
  if (inputs.length === 0) {
    return
  }
  await createAuditEvents(
    db,
    inputs.map((input) => ({
      actorType: input.actorType,
      actorUserId: input.actorUserId ?? null,
      actorScraperId: input.actorScraperId ?? null,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      requestId: input.requestId,
      beforeData: input.beforeData,
      afterData: input.afterData,
      reasonCode: input.reasonCode ?? null,
      reasonNote: input.reasonNote ?? null
    }))
  )
}
