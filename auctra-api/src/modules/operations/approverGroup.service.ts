import type { FastifyInstance } from 'fastify'
import { NotFoundError, UnprocessableEntityError } from '../../http/errors'
import { isPrismaUniqueConstraintError } from '../../infra/prismaErrors'
import { recordAuditEvent } from '../audit/audit.service'
import {
  countApproverGroups,
  createApproverGroup,
  deleteApproverGroupById,
  findApproverGroupByGroupId,
  findApproverGroupById,
  findApproverGroups,
  type ApproverGroupRecord
} from '../../dao/approverGroup.dao'
import { findUserGroupById } from '../../dao/userGroup.dao'
import {
  MAX_APPROVER_GROUPS,
  type AddApproverGroupBody
} from '../../schemas/approverGroups'

export type ApproverGroupOut = {
  id: string
  level: number
  groupId: string
  name: string
  required: boolean
}

export type ApproverGroupsOut = {
  items: ApproverGroupOut[]
}

function toOut(row: ApproverGroupRecord): ApproverGroupOut {
  return {
    id: row.id,
    level: row.level,
    groupId: row.groupId,
    name: row.group.name,
    required: row.required
  }
}

export async function getApproverGroups(
  fastify: FastifyInstance
): Promise<ApproverGroupsOut> {
  const items = await findApproverGroups(fastify.prisma)
  return { items: items.map(toOut) }
}

export async function addApproverGroup(
  fastify: FastifyInstance,
  body: AddApproverGroupBody,
  actorUserId: string,
  requestId: string
): Promise<ApproverGroupOut> {
  const group = await findUserGroupById(fastify.prisma, body.groupId)
  if (!group) {
    throw new UnprocessableEntityError(
      'Approver group references an unknown group',
      'APPROVER_GROUP_INVALID'
    )
  }
  if (group.status !== 'ACTIVE') {
    throw new UnprocessableEntityError(
      'Approver groups cannot use a disabled group',
      'APPROVER_GROUP_INVALID'
    )
  }

  const existing = await findApproverGroupByGroupId(fastify.prisma, group.id)
  if (existing) {
    throw new UnprocessableEntityError(
      'This group is already in the approval chain',
      'APPROVER_GROUP_INVALID'
    )
  }

  const itemCount = await countApproverGroups(fastify.prisma)
  if (itemCount >= MAX_APPROVER_GROUPS) {
    throw new UnprocessableEntityError(
      'Cannot have more than 50 approver groups',
      'APPROVER_GROUP_INVALID'
    )
  }

  try {
    const created = await createApproverGroup(fastify.prisma, {
      level: body.level,
      groupId: group.id,
      required: body.required ?? true
    })
    await recordAuditEvent(fastify.prisma, {
      actorType: 'HUMAN',
      actorUserId,
      action: 'APPROVER_GROUP_ADDED',
      targetType: 'approver_group',
      targetId: created.id,
      requestId,
      afterData: {
        level: created.level,
        groupId: created.groupId,
        name: created.group.name,
        required: created.required
      }
    })
    return toOut(created)
  } catch (error) {
    if (isPrismaUniqueConstraintError(error)) {
      throw new UnprocessableEntityError(
        'This group is already in the approval chain',
        'APPROVER_GROUP_INVALID'
      )
    }
    throw error
  }
}

export async function removeApproverGroup(
  fastify: FastifyInstance,
  id: string,
  actorUserId: string,
  requestId: string
): Promise<{ deleted: true }> {
  const existing = await findApproverGroupById(fastify.prisma, id)
  if (!existing) {
    throw new NotFoundError(
      'Approver group not found',
      'APPROVER_GROUP_NOT_FOUND'
    )
  }

  await deleteApproverGroupById(fastify.prisma, existing.id)
  await recordAuditEvent(fastify.prisma, {
    actorType: 'HUMAN',
    actorUserId,
    action: 'APPROVER_GROUP_REMOVED',
    targetType: 'approver_group',
    targetId: existing.id,
    requestId,
    beforeData: {
      level: existing.level,
      groupId: existing.groupId,
      name: existing.group.name,
      required: existing.required
    }
  })
  return { deleted: true }
}
