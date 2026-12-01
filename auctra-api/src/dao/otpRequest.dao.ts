import type { DbClient } from '../infra/db'

export async function findOtpRequestById(db: DbClient, id: string) {
  return db.otpRequest.findUnique({
    where: { id }
  })
}

export async function findCurrentOtpByDestination(
  db: DbClient,
  channel: string,
  destination: string
) {
  return db.otpRequest.findFirst({
    where: {
      channel,
      destination,
      status: { in: ['ACTIVE', 'PENDING_SEND'] }
    },
    orderBy: { createdAt: 'desc' }
  })
}

export async function createOtpRequest(
  db: DbClient,
  data: {
    id: string
    channel: string
    destination: string
    codeDigest: string
    expiresAt: Date
  }
) {
  return db.otpRequest.create({
    data: {
      ...data,
      status: 'PENDING_SEND',
      attemptCount: 0
    }
  })
}

export async function activateOtpRequest(db: DbClient, id: string) {
  return db.otpRequest.update({
    where: { id },
    data: { status: 'ACTIVE' }
  })
}

export async function incrementOtpAttempt(db: DbClient, id: string) {
  return db.otpRequest.update({
    where: { id },
    data: {
      attemptCount: { increment: 1 }
    }
  })
}

export async function exhaustOtpRequest(db: DbClient, id: string) {
  return db.otpRequest.update({
    where: { id },
    data: { status: 'EXHAUSTED' }
  })
}

export async function deletePreviousOtpRequests(
  db: DbClient,
  channel: string,
  destination: string,
  exceptId?: string
) {
  return db.otpRequest.deleteMany({
    where: {
      channel,
      destination,
      ...(exceptId ? { id: { not: exceptId } } : {})
    }
  })
}

export async function deleteActiveOtpRequestById(db: DbClient, id: string) {
  return db.otpRequest.deleteMany({
    where: {
      id,
      status: 'ACTIVE'
    }
  })
}

export async function deleteOtpRequestById(db: DbClient, id: string) {
  return db.otpRequest.delete({
    where: { id }
  })
}

export async function deleteExpiredOtpRequests(db: DbClient, now = new Date()) {
  return db.otpRequest.deleteMany({
    where: {
      expiresAt: { lte: now }
    }
  })
}
