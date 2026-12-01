import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { loginUser, createUserWithPassword } from '../helpers/authSession'
import { humanBearerHeader } from '../../src/lib/accessToken'
import { signUnsubscribeToken } from '../../src/lib/newsletterToken'

describe('newsletter HTTP routes', () => {
  let app!: TestApp

  beforeAll(async () => {
    app = await buildTestApp()
  })

  afterAll(async () => {
    await app.close()
  })

  it('rejects subscription for unverified user', async () => {
    const email = `unverified-${Date.now()}@example.com`
    const user = await createUserWithPassword(app.prisma, {
      email,
      displayName: 'Unverified User'
    })
    const tokens = await loginUser(app, email)

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/public/newsletter/subscriptions',
      headers: humanBearerHeader(tokens.accessToken),
      payload: {
        criteria: [{ filters: { city: 'Mumbai' } }],
        intervalDays: 7,
        consent: true
      }
    })

    expect(res.statusCode).toBe(400)
    expectErrorEnvelope(res, 400, 'EMAIL_UNVERIFIED')
  })

  it('allows verified user to subscribe with criteria and intervalDays', async () => {
    const email = `verified-${Date.now()}@example.com`
    const user = await createUserWithPassword(app.prisma, {
      email,
      displayName: 'Verified User'
    })
    await app.prisma.user.update({
      where: { id: user.id },
      data: { isEmailVerified: true, emailVerifiedAt: new Date() }
    })

    const tokens = await loginUser(app, email)
    const headers = humanBearerHeader(tokens.accessToken)

    // 1. Subscribe
    const subscribeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/newsletter/subscriptions',
      headers,
      payload: {
        criteria: [
          {
            filters: {
              city: 'Bengaluru',
              propertyType: 'APARTMENT',
              reservePriceMax: 10000000
            }
          }
        ],
        intervalDays: 14,
        consent: true,
        timezone: 'Asia/Kolkata'
      }
    })

    expect(subscribeRes.statusCode).toBe(201)
    const subBody = (expectSuccessEnvelope(subscribeRes, 201) as any).data
    expect(subBody.status).toBe('ACTIVE')
    expect(subBody.intervalDays).toBe(14)
    expect(subBody.criteria).toHaveLength(1)

    // 2. Get Subscription
    const getRes = await app.inject({
      method: 'GET',
      url: '/api/v1/public/newsletter/subscriptions',
      headers
    })
    expect(getRes.statusCode).toBe(200)
    const getBody = (expectSuccessEnvelope(getRes, 200) as any).data
    expect(getBody.id).toBe(subBody.id)

    // 3. Pause Subscription
    const pauseRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/newsletter/subscriptions/pause',
      headers
    })
    expect(pauseRes.statusCode).toBe(200)
    const pauseBody = (expectSuccessEnvelope(pauseRes, 200) as any).data
    expect(pauseBody.status).toBe('PAUSED')

    // 4. Resume Subscription
    const resumeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/newsletter/subscriptions/resume',
      headers
    })
    expect(resumeRes.statusCode).toBe(200)
    const resumeBody = (expectSuccessEnvelope(resumeRes, 200) as any).data
    expect(resumeBody.status).toBe('ACTIVE')

    // 5. Update Frequency
    const freqRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/public/newsletter/subscriptions/frequency',
      headers,
      payload: { intervalDays: 3 }
    })
    expect(freqRes.statusCode).toBe(200)
    const freqBody = (expectSuccessEnvelope(freqRes, 200) as any).data
    expect(freqBody.intervalDays).toBe(3)

    // 6. Add Criterion
    const addCritRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/newsletter/criteria',
      headers,
      payload: {
        filters: { city: 'Pune', rooms: 2 }
      }
    })
    expect(addCritRes.statusCode).toBe(201)
    const critBody = (expectSuccessEnvelope(addCritRes, 201) as any).data
    expect(critBody.status).toBe('ENABLED')

    const replaceFiltersRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/public/newsletter/criteria/${critBody.id}`,
      headers,
      payload: {
        filters: {
          assetClass: 'PROPERTY',
          city: 'Bengaluru',
          propertyType: 'RESIDENTIAL'
        }
      }
    })
    expect(replaceFiltersRes.statusCode).toBe(200)
    const replaced = (expectSuccessEnvelope(replaceFiltersRes, 200) as any).data
    expect(replaced.id).toBe(critBody.id)
    expect(replaced.filters).toEqual({
      assetClass: 'PROPERTY',
      city: 'Bengaluru',
      propertyType: 'RESIDENTIAL'
    })
    expect(replaced.status).toBe('ENABLED')

    // 7. Update Criterion (Disable)
    const updateCritRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/public/newsletter/criteria/${critBody.id}`,
      headers,
      payload: { status: 'DISABLED' }
    })
    expect(updateCritRes.statusCode).toBe(200)
    const updatedCrit = (expectSuccessEnvelope(updateCritRes, 200) as any).data
    expect(updatedCrit.status).toBe('DISABLED')

    // 8. Delete Criterion
    const delCritRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/public/newsletter/criteria/${critBody.id}`,
      headers
    })
    expect(delCritRes.statusCode).toBe(200)

    // 9. Two-step Unsubscribe
    const token = signUnsubscribeToken(
      subBody.id,
      subBody.unsubscribeTokenVersion
    )

    const checkUnsubRes = await app.inject({
      method: 'GET',
      url: `/api/v1/public/newsletter/unsubscribe?token=${token}`
    })
    expect(checkUnsubRes.statusCode).toBe(200)
    expect(checkUnsubRes.headers['content-type']).toContain('text/html')
    expect(checkUnsubRes.body).toContain('Unsubscribed')
    expect(checkUnsubRes.body).toContain(
      '/api/v1/public/newsletter/unsubscribe'
    )
    const stillActive =
      await app.prisma.newsletterSubscription.findUniqueOrThrow({
        where: { id: subBody.id }
      })
    expect(stillActive.status).toBe('ACTIVE')

    const doUnsubRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/newsletter/unsubscribe',
      payload: { token }
    })
    expect(doUnsubRes.statusCode).toBe(200)
    const unsubBody = (expectSuccessEnvelope(doUnsubRes, 200) as any).data
    expect(unsubBody.success).toBe(true)

    const again = await app.inject({
      method: 'POST',
      url: '/api/v1/public/newsletter/unsubscribe',
      payload: { token }
    })
    expect(again.statusCode).toBe(400)
    expectErrorEnvelope(again, 400, 'ALREADY_UNSUBSCRIBED')

    // Verify DB reflects UNSUBSCRIBED
    const finalSub = await app.prisma.newsletterSubscription.findUniqueOrThrow({
      where: { id: subBody.id }
    })
    expect(finalSub.status).toBe('UNSUBSCRIBED')

    // 10. Subscribing again reactivates the same subscription with new criteria
    const resubscribe = await app.inject({
      method: 'POST',
      url: '/api/v1/public/newsletter/subscriptions',
      headers,
      payload: {
        criteria: [{ filters: { city: 'Pune' } }],
        intervalDays: 7,
        consent: true
      }
    })
    const resubscribed = (expectSuccessEnvelope(resubscribe, 201) as any).data
    expect(resubscribed).toMatchObject({
      id: subBody.id,
      status: 'ACTIVE',
      intervalDays: 7
    })
    expect(resubscribed.criteria).toHaveLength(1)
    expect(resubscribed.criteria[0].filters).toEqual({ city: 'Pune' })
    // The link from before unsubscribing no longer works.
    expectErrorEnvelope(
      await app.inject({
        method: 'POST',
        url: '/api/v1/public/newsletter/unsubscribe',
        payload: { token }
      }),
      400,
      'STALE_UNSUBSCRIBE_TOKEN'
    )
  })

  it('rejects the trigger without the cron secret', async () => {
    const missing = await app.inject({
      method: 'POST',
      url: '/api/v1/public/newsletter/trigger',
      payload: {}
    })
    expectErrorEnvelope(missing, 401, 'AUTHENTICATION_REQUIRED')

    const wrong = await app.inject({
      method: 'POST',
      url: '/api/v1/public/newsletter/trigger',
      headers: { 'x-cron-secret': 'not-the-secret' },
      payload: {}
    })
    expectErrorEnvelope(wrong, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('triggers due newsletters and returns how many were enqueued', async () => {
    const cronHeaders = {
      'x-cron-secret': process.env.NEWSLETTER_TRIGGER_SECRET!
    }
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/public/newsletter/trigger',
      headers: cronHeaders,
      payload: {}
    })
    const body = (expectSuccessEnvelope(res, 200) as any).data
    expect(body.status).toBe('TRIGGERED')
    expect(typeof body.enqueuedCount).toBe('number')

    const subId = 'a0000000-0000-4000-8000-000000000001'
    const resSub = await app.inject({
      method: 'POST',
      url: '/api/v1/public/newsletter/trigger',
      headers: cronHeaders,
      payload: { subscriptionId: subId }
    })
    const bodySub = (expectSuccessEnvelope(resSub, 200) as any).data
    expect(bodySub.status).toBe('TRIGGERED')
    expect(bodySub.subscriptionId).toBe(subId)
  })
})
