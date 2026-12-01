function prismaErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return null
  }
  return (error as { code: string }).code
}

export function isPrismaUniqueConstraintError(error: unknown): boolean {
  return prismaErrorCode(error) === 'P2002'
}

export function isPrismaRecordNotFoundError(error: unknown): boolean {
  return prismaErrorCode(error) === 'P2025'
}

/** Postgres SQLSTATE of a failed raw query (Prisma P2010), e.g. 57014 for a statement timeout. */
export function postgresErrorCode(error: unknown): string | null {
  if (prismaErrorCode(error) !== 'P2010') {
    return null
  }
  const code = (error as { meta?: { code?: unknown } }).meta?.code
  return typeof code === 'string' ? code : null
}
