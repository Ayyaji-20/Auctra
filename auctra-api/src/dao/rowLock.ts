import { ConflictError } from '../http/errors'

const MAX_ATTEMPTS = 5
// This function is used to lock a row by its updatedAt timestamp.
export async function lockRowByUpdatedAt(
  read: () => Promise<{ updatedAt: Date } | null>,
  rewrite: (updatedAt: Date) => Promise<{ count: number }>
) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const row = await read()
    if (!row) return
    if ((await rewrite(row.updatedAt)).count === 1) return
  }
  throw new ConflictError(
    'Record is busy, retry the request',
    'VERSION_CONFLICT'
  )
}
