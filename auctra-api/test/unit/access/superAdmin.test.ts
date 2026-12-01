import { describe, expect, it, vi } from 'vitest'
import {
  bootstrapSuperAdminOnStartup,
  provisionSuperAdmin,
  shouldBootstrapSuperAdmin
} from '../../../src/modules/access/superAdmin'

function untouchedAdminPrisma() {
  const admin = {
    email: 'owner@example.com',
    passwordHash: 'rotated-hash',
    status: 'DISABLED' as const,
    isEmailVerified: false
  }
  return {
    admin,
    prisma: {
      user: {
        findUnique: vi.fn().mockResolvedValue(admin),
        upsert: vi.fn(),
        update: vi.fn(),
        create: vi.fn()
      },
      userGroup: {
        findUnique: vi.fn(),
        upsert: vi.fn(),
        create: vi.fn()
      },
      userGroupMember: {
        upsert: vi.fn(),
        create: vi.fn()
      },
      userGroupPermission: {
        deleteMany: vi.fn()
      }
    }
  }
}

describe('shouldBootstrapSuperAdmin', () => {
  it('runs only for development and test startup', () => {
    expect(shouldBootstrapSuperAdmin('development')).toBe(true)
    expect(shouldBootstrapSuperAdmin('test')).toBe(true)
    expect(shouldBootstrapSuperAdmin('production')).toBe(false)
  })
})

describe('production startup', () => {
  it('does not create a default privileged account', async () => {
    const { prisma } = untouchedAdminPrisma()
    prisma.user.findUnique.mockResolvedValue(null)

    await bootstrapSuperAdminOnStartup(prisma as never, 'production')

    expect(prisma.user.upsert).not.toHaveBeenCalled()
    expect(prisma.user.create).not.toHaveBeenCalled()
    expect(prisma.userGroup.upsert).not.toHaveBeenCalled()
    expect(prisma.userGroupPermission.deleteMany).not.toHaveBeenCalled()
  })

  it('does not modify a rotated or disabled administrator on a later start', async () => {
    const { admin, prisma } = untouchedAdminPrisma()

    await bootstrapSuperAdminOnStartup(prisma as never, 'production')
    await bootstrapSuperAdminOnStartup(prisma as never, 'production')

    expect(prisma.user.update).not.toHaveBeenCalled()
    expect(prisma.user.upsert).not.toHaveBeenCalled()
    expect(prisma.userGroupMember.upsert).not.toHaveBeenCalled()
    expect(admin.passwordHash).toBe('rotated-hash')
    expect(admin.status).toBe('DISABLED')
    expect(admin.isEmailVerified).toBe(false)
  })
})

describe('provisionSuperAdmin', () => {
  it('creates an administrator once and leaves an existing account unchanged', async () => {
    const created = {
      id: 'user-1',
      email: 'owner@example.com',
      passwordHash: 'new-hash',
      status: 'ACTIVE'
    }
    const prisma = {
      user: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(created),
        create: vi.fn().mockResolvedValue(created),
        update: vi.fn(),
        upsert: vi.fn()
      },
      userGroup: {
        findUnique: vi.fn().mockResolvedValue({ id: 'group-1' }),
        create: vi.fn()
      },
      userGroupMember: {
        create: vi.fn().mockResolvedValue({})
      }
    }

    const first = await provisionSuperAdmin(prisma as never, {
      email: 'owner@example.com',
      password: 'a-long-secret',
      nodeEnv: 'production',
      confirm: true
    })
    const second = await provisionSuperAdmin(prisma as never, {
      email: 'owner@example.com',
      password: 'a-different-secret',
      nodeEnv: 'production',
      confirm: true
    })

    expect(first).toBe('created')
    expect(second).toBe('unchanged')
    expect(prisma.user.create).toHaveBeenCalledOnce()
    expect(prisma.user.update).not.toHaveBeenCalled()
    expect(prisma.user.upsert).not.toHaveBeenCalled()
  })

  it('refuses production provisioning without an explicit confirm', async () => {
    const prisma = { user: { findUnique: vi.fn() } }

    await expect(
      provisionSuperAdmin(prisma as never, {
        email: 'owner@example.com',
        password: 'a-long-secret',
        nodeEnv: 'production',
        confirm: false
      })
    ).rejects.toThrow('PROVISION_ADMIN_CONFIRM')
    expect(prisma.user.findUnique).not.toHaveBeenCalled()
  })
})
