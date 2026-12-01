import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { createUserWithPassword } from '../helpers/authSession'
import { runNewsletterSchedulerTick } from '../../src/modules/newsletter/newsletterScheduler.service'
import {
  processNewsletterEmailQueueMessage,
  processNewsletterProcessingMessage
} from '../../src/modules/newsletter/newsletterJobs.service'
import { MemoryQueueClient } from '../../src/infra/queue'
import { sentEmails as memoryEmail } from '../helpers/sentEmails'
import { Prisma, PropertyStatus } from '@prisma/client'
import { getAdminUserId } from '../helpers/testDatabase'
import {
  getBaanknetSourceId,
  createTestSourceListing
} from '../helpers/cataloguePersistence'

describe('newsletter pipeline end-to-end', () => {
  let app!: TestApp
  let adminId!: string
  let sourceId!: string

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    sourceId = await getBaanknetSourceId(app.prisma)
  })

  afterAll(async () => {
    await app.close()
  })

  function queue(): MemoryQueueClient {
    if (!(app.infra.queue instanceof MemoryQueueClient)) {
      throw new Error('Tests need QUEUE_DRIVER=memory')
    }
    return app.infra.queue
  }

  function jobContext() {
    return { ...app.infra, log: app.log }
  }

  it('runs complete newsletter cycle: scheduler -> Queue 1 -> Queue 2 -> email delivery with repeat prevention', async () => {
    queue().clear()

    // 1. Create a published property in DB with active auction
    const testCity = `Hyd-${Date.now()}`
    const property = await app.prisma.property.create({
      data: {
        city: testCity,
        locality: 'Gachibowli',
        addressLine: '101 Cyber Towers, Gachibowli',
        stateCode: 'TS',
        propertyTypeCode: 'COMMERCIAL',
        status: PropertyStatus.ACTIVE,
        publishedAt: new Date(),
        publicSnapshotVersion: 1,
        createdById: adminId,
        updatedById: adminId
      }
    })

    const sourceListing = await createTestSourceListing(app.prisma, {
      adminId,
      propertyId: property.id,
      sourceId
    })

    const auction = await app.prisma.auction.create({
      data: {
        propertyId: property.id,
        sourceListingId: sourceListing.id,
        reservePrice: new Prisma.Decimal('12000000'),
        auctionStartsAt: new Date(Date.now() + 7 * 24 * 3600 * 1000), // 7 days in future
        status: 'SCHEDULED'
      }
    })

    // 2. Create verified customer user with active subscription
    const email = `subscriber-${Date.now()}@example.com`
    const user = await createUserWithPassword(app.prisma, {
      email,
      displayName: 'Pipeline Subscriber'
    })
    await app.prisma.user.update({
      where: { id: user.id },
      data: { isEmailVerified: true, emailVerifiedAt: new Date() }
    })

    const pastDate = new Date(Date.now() - 3600 * 1000) // 1 hour in the past (due)
    const subscription = await app.prisma.newsletterSubscription.create({
      data: {
        userId: user.id,
        status: 'ACTIVE',
        intervalDays: 7,
        timezone: 'Asia/Kolkata',
        consentedAt: new Date(),
        nextRunAt: pastDate,
        criteria: {
          create: [
            {
              filters: { city: testCity, propertyType: 'COMMERCIAL' },
              status: 'ENABLED'
            }
          ]
        }
      }
    })

    // 3. Trigger Scheduler Tick

    // 3. Trigger Scheduler Tick
    const enqueuedCount = await runNewsletterSchedulerTick(jobContext())
    expect(enqueuedCount).toBeGreaterThanOrEqual(1)

    const messages = queue().messages
    expect(messages.length).toBeGreaterThanOrEqual(1)

    const matchingMessage = messages.find(
      (message) => message.payload.subscriptionId === subscription.id
    )

    expect(matchingMessage).toBeDefined()

    if (!matchingMessage) {
      throw new Error(
        `No Queue 1 message found for subscription ${subscription.id}`
      )
    }

    const queue1Msg = matchingMessage.payload as any
    expect(queue1Msg.subscriptionId).toBe(subscription.id)

    // 4. Run Queue 1 Worker (Processing & Matching)
    await processNewsletterProcessingMessage(jobContext(), queue1Msg)

    // Verify NewsletterRun was created
    const run = await app.prisma.newsletterRun.findUniqueOrThrow({
      where: {
        subscriptionId_periodStart: {
          subscriptionId: subscription.id,
          periodStart: new Date(queue1Msg.periodStart)
        }
      },
      include: { emailJob: true }
    })
    expect(run.matchedCount).toBeGreaterThanOrEqual(1)
    expect(run.selectedCount).toBeGreaterThanOrEqual(1)
    expect(run.emailJob).not.toBeNull()
    expect(run.emailJob?.status).toBe('QUEUED')

    // 5. Run Queue 2 Worker (Email Delivery)
    memoryEmail(app).clear()
    await processNewsletterEmailQueueMessage(jobContext(), {
      emailJobId: run.emailJob!.id,
      runId: run.id,
      subscriptionId: subscription.id,
      periodStart: queue1Msg.periodStart
    })

    // Verify email was dispatched by provider
    const sentEmails = memoryEmail(app).sent
    expect(sentEmails).toHaveLength(1)
    expect(sentEmails[0].recipientEmail).toBe(email)
    expect(sentEmails[0].htmlContent).toContain(testCity)
    expect(sentEmails[0].htmlContent).toContain('1,20,00,000')

    // Verify NewsletterEmailJob marked SENT
    const completedEmailJob =
      await app.prisma.newsletterEmailJob.findUniqueOrThrow({
        where: { id: run.emailJob!.id }
      })
    expect(completedEmailJob.status).toBe('SENT')
    expect(completedEmailJob.providerMessageId).toBeDefined()

    // Verify Delivery records stored with fingerprint
    const deliveries = await app.prisma.newsletterDelivery.findMany({
      where: { subscriptionId: subscription.id }
    })
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0].propertyId).toBe(property.publicId)
    expect(deliveries[0].contentFingerprint).toBeDefined()

    // Verify nextRunAt advanced by 7 days
    const updatedSub =
      await app.prisma.newsletterSubscription.findUniqueOrThrow({
        where: { id: subscription.id }
      })
    expect(updatedSub.nextRunAt!.getTime()).toBeGreaterThan(Date.now())
    expect(updatedSub.leaseUntilAt).toBeNull()

    // 6. Test Repeat Suppression: If we process again without updates, the property should be suppressed!
    const cycle2Period = new Date().toISOString()
    queue().clear()

    await processNewsletterProcessingMessage(jobContext(), {
      subscriptionId: subscription.id,
      periodStart: cycle2Period,
      force: true
    })

    const run2 = await app.prisma.newsletterRun.findUniqueOrThrow({
      where: {
        subscriptionId_periodStart: {
          subscriptionId: subscription.id,
          periodStart: new Date(cycle2Period)
        }
      }
    })
    // Candidate was matched in search, but selectedCount is 0 because unchanged property was suppressed!
    expect(run2.selectedCount).toBe(0)

    // 7. Test Meaningful Update: Price drop on auction allows property to be sent again!
    await app.prisma.auction.update({
      where: { id: auction.id },
      data: { reservePrice: new Prisma.Decimal('11000000') }
    })

    const cycle3Period = new Date(Date.now() + 1000).toISOString()
    await processNewsletterProcessingMessage(jobContext(), {
      subscriptionId: subscription.id,
      periodStart: cycle3Period,
      force: true
    })

    const run3 = await app.prisma.newsletterRun.findUniqueOrThrow({
      where: {
        subscriptionId_periodStart: {
          subscriptionId: subscription.id,
          periodStart: new Date(cycle3Period)
        }
      }
    })
    // With price changed, fingerprint changed -> eligible again!
    expect(run3.selectedCount).toBe(1)
  })
  it('sends once when the scheduler queued the same subscription twice', async () => {
    const testCity = `Pune-${Date.now()}`
    const property = await app.prisma.property.create({
      data: {
        city: testCity,
        locality: 'Baner',
        addressLine: '7 Baner Road',
        stateCode: 'MH',
        propertyTypeCode: 'RESIDENTIAL',
        status: PropertyStatus.ACTIVE,
        publishedAt: new Date(),
        publicSnapshotVersion: 1,
        createdById: adminId,
        updatedById: adminId
      }
    })
    const sourceListing = await createTestSourceListing(app.prisma, {
      adminId,
      propertyId: property.id,
      sourceId
    })
    await app.prisma.auction.create({
      data: {
        propertyId: property.id,
        sourceListingId: sourceListing.id,
        reservePrice: new Prisma.Decimal('5000000'),
        auctionStartsAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
        status: 'SCHEDULED'
      }
    })
    const user = await createUserWithPassword(app.prisma, {
      email: `twice-${Date.now()}@example.com`,
      displayName: 'Twice Subscriber'
    })
    await app.prisma.user.update({
      where: { id: user.id },
      data: { isEmailVerified: true, emailVerifiedAt: new Date() }
    })
    const subscription = await app.prisma.newsletterSubscription.create({
      data: {
        userId: user.id,
        status: 'ACTIVE',
        intervalDays: 7,
        timezone: 'Asia/Kolkata',
        consentedAt: new Date(),
        nextRunAt: new Date(Date.now() - 3 * 3600 * 1000),
        criteria: {
          create: [{ filters: { city: testCity }, status: 'ENABLED' }]
        }
      }
    })
    const context = jobContext()
    const periods = [
      new Date(Date.now() - 2 * 3600 * 1000).toISOString(),
      new Date(Date.now() - 3600 * 1000).toISOString()
    ]

    for (const periodStart of periods) {
      await processNewsletterProcessingMessage(context, {
        subscriptionId: subscription.id,
        periodStart
      })
    }
    const runs = await app.prisma.newsletterRun.findMany({
      where: { subscriptionId: subscription.id },
      include: { emailJob: true },
      orderBy: { periodStart: 'asc' }
    })
    expect(runs).toHaveLength(2)

    memoryEmail(app).clear()
    for (const run of runs) {
      await processNewsletterEmailQueueMessage(context, {
        emailJobId: run.emailJob!.id,
        runId: run.id,
        subscriptionId: subscription.id,
        periodStart: run.periodStart.toISOString()
      })
    }

    expect(memoryEmail(app).sent).toHaveLength(1)
    const jobs = await app.prisma.newsletterEmailJob.findMany({
      where: { subscriptionId: subscription.id },
      include: { run: true },
      orderBy: { createdAt: 'asc' }
    })
    expect(jobs.map((job) => job.status)).toEqual(['SENT', 'SKIPPED'])
    expect(jobs.map((job) => job.run.status)).toEqual([
      'COMPLETED',
      'COMPLETED'
    ])

    await processNewsletterProcessingMessage(context, {
      subscriptionId: subscription.id,
      periodStart: new Date().toISOString()
    })
    expect(
      await app.prisma.newsletterRun.count({
        where: { subscriptionId: subscription.id }
      })
    ).toBe(2)
  })

  async function subscribedToNewCity(label: string) {
    const city = `${label}-${Date.now()}`
    const createProperty = async (title: string) => {
      const property = await app.prisma.property.create({
        data: {
          city,
          title,
          addressLine: `${title} road`,
          stateCode: 'KA',
          propertyTypeCode: 'RESIDENTIAL',
          status: PropertyStatus.ACTIVE,
          publishedAt: new Date(),
          publicSnapshotVersion: 1,
          createdById: adminId,
          updatedById: adminId
        }
      })
      const listing = await createTestSourceListing(app.prisma, {
        adminId,
        propertyId: property.id,
        sourceId
      })
      await app.prisma.auction.create({
        data: {
          propertyId: property.id,
          sourceListingId: listing.id,
          reservePrice: new Prisma.Decimal('5000000'),
          auctionStartsAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
          status: 'SCHEDULED'
        }
      })
      return property
    }
    const user = await createUserWithPassword(app.prisma, {
      email: `${label.toLowerCase()}-${Date.now()}@example.com`,
      displayName: label
    })
    await app.prisma.user.update({
      where: { id: user.id },
      data: { isEmailVerified: true, emailVerifiedAt: new Date() }
    })
    const subscription = await app.prisma.newsletterSubscription.create({
      data: {
        userId: user.id,
        status: 'ACTIVE',
        intervalDays: 7,
        timezone: 'Asia/Kolkata',
        consentedAt: new Date(),
        nextRunAt: new Date(Date.now() - 3600 * 1000),
        criteria: { create: [{ filters: { city }, status: 'ENABLED' }] }
      }
    })
    const periodStart = new Date(Date.now() - 3600 * 1000).toISOString()
    await processNewsletterProcessingMessage(jobContext(), {
      subscriptionId: subscription.id,
      periodStart
    })
    const run = await app.prisma.newsletterRun.findUniqueOrThrow({
      where: {
        subscriptionId_periodStart: {
          subscriptionId: subscription.id,
          periodStart: new Date(periodStart)
        }
      },
      include: { emailJob: true }
    })
    const message = {
      emailJobId: run.emailJob!.id,
      runId: run.id,
      subscriptionId: subscription.id,
      periodStart
    }
    return { createProperty, subscription, run, message }
  }

  it('sends the properties the processing job selected, not a fresh match', async () => {
    const setup = await subscribedToNewCity('Selected')
    // Nothing matched at processing time; a property published afterwards is not added.
    await setup.createProperty('Published later')
    memoryEmail(app).clear()
    await processNewsletterEmailQueueMessage(jobContext(), setup.message)
    expect(memoryEmail(app).sent).toHaveLength(1)
    expect(memoryEmail(app).sent[0]!.htmlContent).not.toContain(
      'Published later'
    )
    expect(
      await app.prisma.newsletterDelivery.count({
        where: { runId: setup.run.id }
      })
    ).toBe(0)
  })

  it('does not send again when recording a sent email fails', async () => {
    const setup = await subscribedToNewCity('Recorded')
    let failed = false
    const flakyDb = new Proxy(app.infra.db, {
      get(target, property, receiver) {
        if (property === '$transaction' && !failed) {
          failed = true
          return () => Promise.reject(new Error('database unavailable'))
        }
        return Reflect.get(target, property, receiver)
      }
    })
    memoryEmail(app).clear()
    await expect(
      processNewsletterEmailQueueMessage(
        { ...jobContext(), db: flakyDb },
        setup.message
      )
    ).rejects.toThrow('database unavailable')

    // SQS redelivers the message.
    await processNewsletterEmailQueueMessage(jobContext(), setup.message)

    expect(memoryEmail(app).sent).toHaveLength(1)
    const job = await app.prisma.newsletterEmailJob.findUniqueOrThrow({
      where: { id: setup.message.emailJobId },
      include: { run: true }
    })
    expect(job.status).toBe('SENT')
    expect(job.run.status).toBe('COMPLETED')
    const subscription =
      await app.prisma.newsletterSubscription.findUniqueOrThrow({
        where: { id: setup.subscription.id }
      })
    expect(subscription.nextRunAt!.getTime()).toBeGreaterThan(Date.now())
    expect(subscription.leaseUntilAt).toBeNull()
  })
})
