import { env } from './env'

export function isDevelopmentMode(): boolean {
  return env.NODE_ENV === 'development'
}

export function isNonProductionMode(): boolean {
  return env.NODE_ENV !== 'production'
}
