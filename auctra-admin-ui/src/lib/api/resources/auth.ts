import { apiRequestServer } from "@/lib/api/server-request";
import type { AuthTokens, HumanProfile } from "@/lib/api/types/session";

type LoginInput = {
  email: string;
  password: string;
};

/** Exchanges operator credentials for access and refresh tokens. */
export async function loginHuman(
  input: LoginInput,
  clientIp?: string | null,
): Promise<AuthTokens> {
  return apiRequestServer<AuthTokens>("/api/v1/auth/login", {
    method: "POST",
    body: input,
    clientIp,
  });
}

/** Loads the signed-in operator profile and permission list. */
export async function getHumanProfile(accessToken: string): Promise<HumanProfile> {
  return apiRequestServer<HumanProfile>("/api/v1/auth/me", {
    accessToken,
  });
}

/** Rotates the refresh token and returns a new token pair. */
export async function refreshHuman(
  refreshToken: string,
  clientIp?: string | null,
): Promise<AuthTokens> {
  return apiRequestServer<AuthTokens>("/api/v1/auth/refresh", {
    method: "POST",
    body: { refreshToken },
    clientIp,
  });
}

/** Revokes the refresh token server-side. */
export async function logoutHuman(refreshToken: string): Promise<{ revoked: boolean }> {
  return apiRequestServer<{ revoked: boolean }>("/api/v1/auth/logout", {
    method: "POST",
    body: { refreshToken },
  });
}
