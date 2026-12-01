import { env } from './env'

export type AuthConfig = {
  signingSecret: string
  accessTokenTtlSeconds: number
  refreshTokenTtlSeconds: number
}

export function getAuthConfig(): AuthConfig {
  return {
    signingSecret: env.JWT_SECRET,
    accessTokenTtlSeconds: env.LOGIN_ACCESS_TOKEN_EXPIRE_SECONDS,
    refreshTokenTtlSeconds: env.LOGIN_REFRESH_TOKEN_EXPIRE_SECONDS
  }
}
