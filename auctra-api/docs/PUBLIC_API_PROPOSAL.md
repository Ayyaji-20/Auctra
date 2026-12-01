# Public site API proposal

Working document for the customer-facing site (design: https://auctrav2.netlify.app). Each
section is proposed, reviewed and approved before the next one; approved sections become
`openapi.yaml`. All routes use the existing envelope `{ success, data, meta }` and error codes.

| # | Area | Status |
|---|---|---|
| 1 | Sign-in and account | **Reviewed — 2 open questions (1.7)** |
| 2 | Onboarding and preferences | **Proposed — awaiting review** |
| 3 | Watchlist | Not started |
| 4 | Auction detail actions (interest, checklist, views) | Not started |
| 5 | Reminders, alerts and saved searches | Not started |
| 6 | Pro plans and subscription | Not started |
| 7 | Ask Auctra | Not started |
| 8 | Public search and feed | Not started |

## Decisions so far

| Topic | Decision | Notes |
|---|---|---|
| Preferences | One row per user for single-value settings; lists get their own tables | |
| Onboarding questions | Defined in the frontend, versioned (`onboarding_v1`); the API stores answer keys only, checked against fixed lists | No question tables |
| Compare | Browser only: list in the URL (`/compare?ids=…`) and browser storage. No table, no API. Free-plan limit (3) enforced in the page | Like GSMArena / CarDekho compare pages. Pro "export" later is one endpoint taking IDs |
| Location | Nothing stored. Onboarding's city only sets the starting URL; the header switcher, recent cities and "use current location" stay in the browser | Alerts come from saved searches (section 5). Profile line "Has bid before · Pune" needs to drop the city or read it from the browser |

---

## 1. Sign-in and account

One flow for both "Create your free account" and "I already have an account": the user proves
they own a mobile number, an email address or a Google account. If no account matches, one is
created. Customers can also use email + password: the existing `POST /auth/register` and
`POST /auth/login` stay available to them alongside codes and Google.

Customers reuse the operator session machinery: same access/refresh tokens, same
`POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me`. Customers have `userType = CUSTOMER`
and no groups, so no operator permission ever applies to them.

### 1.1 Send a code

`POST /api/v1/auth/otp/send`

```json
{ "channel": "SMS", "destination": "+919876543210" }
```

```json
{ "channel": "EMAIL", "destination": "ravi@example.com" }
```

`200`

```json
{
  "requestId": "6f1c…",
  "maskedDestination": "+91 98765 •••10",
  "expiresAt": "2026-11-02T10:05:00.000Z",
  "resendAfterSeconds": 30,
  "codeLength": 6
}
```

- Mobile numbers are stored in E.164 (`+91…`); only Indian numbers for now.
- Calling it again for the same destination is "Resend": allowed after `resendAfterSeconds`,
it replaces the earlier code.
- The response is the same whether or not an account exists, so the endpoint can't be used to
check who is registered.
- Errors: `400 INVALID_DESTINATION`, `429 RATE_LIMITED` (with `retryAfterSeconds`).

### 1.2 Verify the code (signs in or creates the account)

`POST /api/v1/auth/otp/verify`

```json
{ "requestId": "6f1c…", "code": "482913" }
```

`200`

```json
{
  "accessToken": "at_…",
  "refreshToken": "rt_…",
  "isNewUser": true,
  "user": {
    "id": "a1b2…",
    "displayName": null,
    "phone": "+919876543210",
    "email": null,
    "onboardingCompleted": false
  }
}
```

- `isNewUser` / `onboardingCompleted` tell the frontend to show "What should we call you?" and the
onboarding questions (section 2).
- Errors: `400 OTP_INVALID` (`attemptsLeft` in details), `410 OTP_EXPIRED`,
`429 OTP_ATTEMPTS_EXCEEDED` (after 5 wrong codes; request a new code).

### 1.3 Continue with Google

`POST /api/v1/auth/google`

```json
{ "idToken": "<Google ID token from Google Identity Services>" }
```

`200` — same body as 1.2.

- The API checks the token's signature, issuer, audience (our Google client ID) and that
`email_verified` is true.
- Match order: an account already linked to this Google account → an account with the same
verified email (then link Google to it; **decided**: same email = one account, whether it came
from Google, an email code or email + password) → otherwise create one, taking `name` as
`displayName`.
- Errors: `401 GOOGLE_TOKEN_INVALID`.

### 1.4 Existing endpoints reused unchanged

| Endpoint | Use |
|---|---|
| `POST /api/v1/auth/register` | Email + password sign-up (kept for customers) |
| `POST /api/v1/auth/login` | Email + password sign-in (kept for customers) |
| `POST /api/v1/auth/refresh` | `{ refreshToken }` → new token pair |
| `POST /api/v1/auth/logout` | `{ refreshToken }` → ends the session ("Sign out — clears this device") |
| `GET /api/v1/auth/me` | Response gains `phone`, `onboardingCompleted` for customers |

### 1.5 Rules

| Rule | Value |
|---|---|
| Code | 6 digits, stored hashed, valid 10 minutes |
| Wrong attempts | 5 per code |
| Resend | after 30 s; at most 5 codes per destination per hour |
| Per IP | at most 20 codes per hour (existing `auth_rate_limit_buckets`) |
| Development | a fixed code from env, never in production |

**Approved** as starting values; each one is an env setting.

### 1.6 Tables

`users` **(changes)**

| Column | Change |
|---|---|
| `email` | becomes optional (still unique when present) |
| `phone` | **new**, `VARCHAR(20)`, unique when present, E.164 |
| `phone_verified_at` | **new** |
| `google_subject` | **new**, unique when present (Google's account ID) |
| `display_name` | becomes optional until onboarding sets it |
| check | at least one of `email`, `phone` is present |

Operators are untouched: they keep email + password.

`otp_challenges` **(new)**

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | returned as `requestId` |
| `channel` | enum `SMS`, `EMAIL` | |
| `destination` | varchar | normalised phone or lower-cased email |
| `code_hash` | char(64) | HMAC of the code |
| `attempts` | int | wrong tries so far |
| `expires_at`, `consumed_at`, `created_at` | timestamptz | |
| `ip_address` | varchar(45) | for abuse checks |

Index on `(destination, created_at)`. Old rows are removed by the existing manual cleanup script.

```
users 1 ──< human_sessions        (existing)
users 1 ──< otp_challenges?       (no FK: the user may not exist yet; matched by destination)
```

### 1.7 Decisions and open questions

Decided:

- Same email via Google, email code or email + password → **one account**.
- Email + password stays for customers, alongside codes and Google.
- Limits in 1.5 approved.

Open:

1. **Linking a second sign-in method.** A user signed up by mobile later taps "Continue with

   Google" with an email no account has: new separate account, ask them to sign in by mobile
     first, or allow linking only from Profile while signed in?
2. **Password with mobile.** Today's password login takes an email only. Should a customer who

   signed up by mobile be able to set a password and sign in with mobile + password?
3. **SMS provider** (MSG91, Gupshup, Twilio…) and DLT template registration: who owns it? Until

   then, email codes work everywhere and SMS works only in development.

---

## 2. Onboarding and preferences

Everything here is one value per user, so it lives in one `user_preferences` row (created on
first sign-in). Questions are defined in the frontend; the API only accepts the answer keys
below. Location is not stored (see Decisions).

### 2.1 Save onboarding answers

Sent once, from the last onboarding screen ("Show auctions"). Re-sent from Profile →
"Update my preferences".

`PUT /api/v1/me/onboarding`

```json
{
  "version": "onboarding_v1",
  "displayName": "Ravi Kumar",
  "experienceLevel": "OCCASIONAL",
  "interests": ["RESIDENTIAL", "LOW_RISK"]
}
```

| Field | Allowed values | Screen |
|---|---|---|
| `displayName` | 1–100 characters | "What should we call you?" |
| `experienceLevel` | `FIRST_TIME`, `OCCASIONAL`, `REGULAR` | "Have you invested in a bank auction before?" |
| `interests` | any of `BELOW_MARKET`, `LOW_RISK`, `RESIDENTIAL`, `COMMERCIAL`, `LAND`; at least one, or `[]` when skipped | "What kind of auctions interest you?" |

`200` → the preferences object (2.2). Sets `onboardedAt` the first time.
Errors: `400 VALIDATION_FAILED` for an unknown key or version.

### 2.2 Read and change preferences

`GET /api/v1/me/preferences`

```json
{
  "onboarding": {
    "version": "onboarding_v1",
    "completedAt": "2026-11-02T10:06:00.000Z",
    "experienceLevel": "OCCASIONAL",
    "interests": ["RESIDENTIAL", "LOW_RISK"]
  },
  "display": { "areaUnit": "SQ_FT", "language": "en" },
  "readiness": {
    "kycDone": true,
    "fundsReady": true,
    "portalRegistered": false
  }
}
```

`PATCH /api/v1/me/preferences` — send only what changed:

```json
{ "display": { "areaUnit": "SQ_M" }, "readiness": { "portalRegistered": true } }
```

`200` → full preferences object.

- `areaUnit`: `SQ_FT`, `SQ_M`, `SQ_YD`, `ACRE` (prices stay per sq ft in the API; the frontend
converts for display).
- `readiness` is the Profile "Ready to bid" list. Each tick is the user's own statement; the API
stores when it was ticked. The fourth item, "Expressed interest in an auction", is not stored
here: it is true when the user has any lead (section 4).
- Notification settings (reminder times, alert types, channels, quiet hours) are in the same row
but have their own endpoints in section 5.

### 2.3 Profile header numbers

"4 Saved · 2 Comparing · 1 Interested" — `GET /api/v1/auth/me` gains:

```json
{ "counts": { "saved": 4, "interested": 1 }, "onboardingCompleted": true }
```

"Comparing" comes from the browser (compare is browser-only).

### 2.4 Table

`user_preferences` **(new, one row per user)**

| Column | Type | Notes |
|---|---|---|
| `user_id` | uuid, PK, FK → `users` | |
| `onboarding_version` | varchar(32) | e.g. `onboarding_v1` |
| `onboarded_at` | timestamptz | null until finished |
| `experience_level` | enum | `FIRST_TIME`, `OCCASIONAL`, `REGULAR` |
| `interests` | enum[] | |
| `area_unit` | enum | default `SQ_FT` |
| `language` | varchar(8) | default `en` |
| `kyc_done_at`, `funds_ready_at`, `portal_registered_at` | timestamptz | null = not ticked |
| *notification columns* | | section 5 |
| `version`, `created_at`, `updated_at` | | optimistic locking like the rest of the API |

```
users 1 ──1 user_preferences
```

### 2.5 Decisions and open questions

Decided:

- **Appearance (Dark/Light)** stays in the browser only (it is per device); no column.

Open:

1. **Budget.** The prototype keeps a `budget` field but no screen asks for it. Drop it, or is a

   budget question coming (it would add e.g. `max_reserve_price`)?
2. **Language.** Which languages are planned? Does it change only the app, or also alert and

   email text?
3. **"Registered on e-auction portal": one tick or one per portal.**
   - One tick: one column, `"portalRegistered": true`.
   - Per portal: a `user_portal_registrations (user, portal, registered_at)` table and
    `"registeredPortals": ["MSTC"]`; lets an auction's "Register on the portal" checklist step
    tick itself when the user is already on that auction's portal. The one-tick version can't.
4. **Interests** — same column either way; what reads it is decided in section 5 (default alert

   filter for users with no saved search?) and section 8 (server-side feed ranking, needed
     because results are paged).
