import type { FastifyPluginAsync } from 'fastify'
import { requireAnyPermission, requirePermission } from '../../http/guards'
import { Permission } from '../../modules/access/permissions'
import { sendSuccess } from '../../http/envelope'
import candidateRoutes from './candidates'
import publicationRoutes from './publications'
import reviewCaseRoutes from './reviewCases'
import sourceListingRoutes from './sourceListings'
import propertyDocumentRoutes from './propertyDocuments'
import approverGroupRoutes from './approverGroups'
import catalogueRoutes from './catalogue'
import { getOperationsReferenceData } from '../../modules/operations/referenceData.service'

const operationsRoutes: FastifyPluginAsync = async (fastify) => {
  await fastify.register(candidateRoutes)
  await fastify.register(reviewCaseRoutes)
  await fastify.register(approverGroupRoutes)
  await fastify.register(sourceListingRoutes)
  await fastify.register(publicationRoutes)
  await fastify.register(propertyDocumentRoutes)
  await fastify.register(catalogueRoutes)

  fastify.get(
    '/leads',
    { preHandler: requirePermission(Permission.LeadRead) },
    async (_request, reply) => {
      return sendSuccess(reply, { items: [] }, 200, { nextCursor: null })
    }
  )

  // Stewards and approvers need the review codes. Publishers need the
  // unpublish reasons on the property page. catalogue:read alone is not enough.
  fastify.get(
    '/reference-data',
    {
      preHandler: requireAnyPermission([
        Permission.CandidateReview,
        Permission.CandidateApprove,
        Permission.PropertyPublish
      ])
    },
    async (_request, reply) => {
      return sendSuccess(reply, getOperationsReferenceData(), 200)
    }
  )
}

export default operationsRoutes
