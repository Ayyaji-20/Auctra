export type AuthTokens = {
  accessToken: string;
  refreshToken: string;
};

export type AccessGroup = {
  id: string;
  code: string;
  name: string;
};

export type HumanProfile = {
  id: string;
  email: string;
  displayName: string;
  status: string;
  groupCodes: string[];
  groups: AccessGroup[];
  permissions: string[];
};

export type SessionProfile = {
  email: string;
  displayName: string;
  roleLabel: string;
  initials: string;
  permissions: string[];
  groupCodes: string[];
};
