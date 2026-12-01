import type { SafeValidationErrorOut } from '../interfaces/ingestionQuery.interface'

export function mapValidationErrors(
  errors: { fieldPath: string; code: string; message: string }[]
): SafeValidationErrorOut[] {
  return errors.map((error) => ({
    code: error.code,
    path: error.fieldPath,
    message: error.message
  }))
}
