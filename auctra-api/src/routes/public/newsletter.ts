import { actorId } from '../../http/actor'
import type { FastifyPluginAsync } from 'fastify'
import {
  parseParamsOrThrow,
  parseRequestBodyOrThrow,
  queryStringOrEmpty
} from '../../http/validate'
import { requireCronSecret, requireHumanAuth } from '../../http/guards'
import {
  addCriterionBodySchema,
  createSubscriptionBodySchema,
  criterionParamsSchema,
  triggerBodySchema,
  updateCriterionBodySchema,
  updateFrequencyBodySchema,
  unsubscribeBodySchema
} from '../../schemas/newsletter'
import {
  addCriterion,
  createSubscription,
  deleteCriterion,
  getSubscription,
  pauseSubscription,
  resumeSubscription,
  renderUnsubscribePage,
  unsubscribeByToken,
  updateCriterion,
  updateFrequency
} from '../../modules/newsletter/subscription.service'
import { sendSuccess } from '../../http/envelope'
import {
  enqueueNewsletterSubscription,
  runNewsletterSchedulerTick
} from '../../modules/newsletter/newsletterScheduler.service'

const newsletterRoutes: FastifyPluginAsync = async (fastify) => {
  // 1. Create Newsletter Subscription
  fastify.post(
    '/subscriptions',
    { preHandler: [requireHumanAuth()] },
    async (request, reply) => {
      const body = parseRequestBodyOrThrow(
        createSubscriptionBodySchema,
        request.body
      )
      const subscription = await createSubscription(
        fastify,
        actorId(request),
        body,
        request.ip
      )
      return sendSuccess(reply, subscription, 201)
    }
  )

  // 2. Get Current Subscription
  fastify.get(
    '/subscriptions',
    { preHandler: [requireHumanAuth()] },
    async (request, reply) => {
      const subscription = await getSubscription(fastify, actorId(request))
      return sendSuccess(reply, subscription, 200)
    }
  )

  // 3. Pause Subscription
  fastify.post(
    '/subscriptions/pause',
    { preHandler: [requireHumanAuth()] },
    async (request, reply) => {
      const subscription = await pauseSubscription(fastify, actorId(request))
      return sendSuccess(reply, subscription, 200)
    }
  )

  // 4. Resume Subscription
  fastify.post(
    '/subscriptions/resume',
    { preHandler: [requireHumanAuth()] },
    async (request, reply) => {
      const subscription = await resumeSubscription(fastify, actorId(request))
      return sendSuccess(reply, subscription, 200)
    }
  )

  // 5. Update Frequency
  fastify.patch(
    '/subscriptions/frequency',
    { preHandler: [requireHumanAuth()] },
    async (request, reply) => {
      const body = parseRequestBodyOrThrow(
        updateFrequencyBodySchema,
        request.body
      )
      const subscription = await updateFrequency(
        fastify,
        actorId(request),
        body.intervalDays
      )
      return sendSuccess(reply, subscription, 200)
    }
  )

  // 6. Add Criterion
  fastify.post(
    '/criteria',
    { preHandler: [requireHumanAuth()] },
    async (request, reply) => {
      const body = parseRequestBodyOrThrow(addCriterionBodySchema, request.body)
      const criterion = await addCriterion(
        fastify,
        actorId(request),
        body.filters
      )
      return sendSuccess(reply, criterion, 201)
    }
  )

  // 7. Update a criterion's filters or enabled status
  fastify.patch(
    '/criteria/:id',
    { preHandler: [requireHumanAuth()] },
    async (request, reply) => {
      const params = parseParamsOrThrow(criterionParamsSchema, request.params)
      const body = parseRequestBodyOrThrow(
        updateCriterionBodySchema,
        request.body
      )
      const criterion = await updateCriterion(
        fastify,
        actorId(request),
        params.id,
        body
      )
      return sendSuccess(reply, criterion, 200)
    }
  )

  // 8. Delete Criterion
  fastify.delete(
    '/criteria/:id',
    { preHandler: [requireHumanAuth()] },
    async (request, reply) => {
      const params = parseParamsOrThrow(criterionParamsSchema, request.params)
      const result = await deleteCriterion(fastify, actorId(request), params.id)
      return sendSuccess(reply, result, 200)
    }
  )

  // 9. Unsubscribe page. GET does not change the subscription.
  fastify.get('/unsubscribe', async (request, reply) => {
    const token = queryStringOrEmpty(request.query, 'token')
    reply.type('text/html; charset=utf-8')
    return reply.code(token ? 200 : 400).send(renderUnsubscribePage(token))
  })

  // 10. Two-Step Unsubscribe — Step 2: Actionable Mutation
  fastify.post('/unsubscribe', async (request, reply) => {
    const body = parseRequestBodyOrThrow(unsubscribeBodySchema, request.body)
    const result = await unsubscribeByToken(fastify, body.token)
    return sendSuccess(reply, result, 200)
  })

  // 11. Scheduler trigger, called by the OS cron with the `x-cron-secret` header.
  fastify.post(
    '/trigger',
    { preHandler: [requireCronSecret()] },
    async (request, reply) => {
      const body = parseRequestBodyOrThrow(
        triggerBodySchema,
        request.body || {}
      )
      const subscriptionId = body?.subscriptionId

      if (subscriptionId) {
        await enqueueNewsletterSubscription(
          { ...fastify.infra, log: request.log },
          subscriptionId
        )

        return sendSuccess(
          reply,
          {
            status: 'TRIGGERED',
            subscriptionId,
            message: 'Newsletter subscription enqueued to SQS processing queue'
          },
          200
        )
      }

      const enqueuedCount = await runNewsletterSchedulerTick({
        ...fastify.infra,
        log: request.log
      })

      return sendSuccess(
        reply,
        {
          status: 'TRIGGERED',
          enqueuedCount,
          message: 'Newsletter scheduler tick completed'
        },
        200
      )
    }
  )
}

export default newsletterRoutes
