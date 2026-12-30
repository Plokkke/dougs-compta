# Changelog

## 1.3.1

### Fixed

- Logging in works again: Dougs renamed its session cookie from `auth_session` to `__Host-auth_session`. Session tokens
  saved before the change stay valid.

## 1.3.0

### Added

- `VAT_EXEMPTION_REASONS` lists the four reasons Dougs offers for a purchase without VAT: inside the European Union
  (reverse charge at 20 %), outside the European Union, VAT not applicable, lost supporting documents. Dougs refuses to
  validate an exempt expense that has no reason; the n8n node offers all four.

## 1.2.0

### Added

- `ExpenseInput.vatRate` books an expense with an explicit VAT rate (`0.2` for 20 %); the net amount and the VAT are
  split as Dougs rounds them.
- `updateExpenseAmount` gives a single-category expense a new total, keeping its VAT treatment: useful when a foreign
  currency expense is booked first and its euro amount is known once the bank has debited it.
- `attachFile` attaches a receipt or any other proof directly to an operation, as the web app's document button does.

## 1.1.0

### Added

- Email verification codes at login: the client requests the email, then `onMfaChallenge` provides the code. It
  detects whether the new session is already authenticated, so accounts without a second factor keep working.
- `requestLoginCode` and `verifyLoginCode` expose both halves of that login, for callers that cannot prompt (an n8n
  workflow reads the code from the mailbox), and `DougsMfaRequiredError` tells them a new code is needed.
- `auth` accepts credentials together with a saved `sessionToken`: the saved session is used first, and the client logs
  in again only once it expires.

## 1.0.1

### Fixed

- Schemas aligned with responses recorded on a real account: categories may have a `null` description and no
  `keywords` (now `[]`), a car may have no partner, vendor invoices may be `partially_paid`.
- Schema errors list the first five issues and count the rest, instead of printing every failing item.

## 1.0.0

Rewrite on the platform `fetch`; the only runtime dependency left is Zod (axios, lodash, luxon and mime-types removed).

### Breaking changes

- `DougsApiByLogin({ username, password })` becomes `new DougsClient({ auth: { email, password } })`, or
  `{ auth: { sessionToken } }` to reuse an existing session.
- Money inputs are integer cents with an explicit name: `ExpenseInput.amountCents` replaces `amount`.
- Dates are `YYYY-MM-DD` strings instead of luxon `DateTime`.
- `MileageInput.distanceKm` replaces `distance`.
- `getCars`, `getPartners`, `getCategories` are renamed `listCars`, `listPartners`, `listCategories`.
- Responses keep the fields the SDK does not model (they used to be stripped).

### Added

- Retries that never replay a non-idempotent `POST` after a 5xx, and honour `Retry-After`.
- Re-login on HTTP 401 and before the session cookie expires.
- `iterateOperations` / `listOperations` walk every page of operations.
- `listVendorInvoices`, `downloadFile`, `getCompany`, `listCollection`.
- Typed errors: `DougsApiError`, `DougsSchemaError`, `DougsAuthError`.

### Packaging

- Only the built library is published (`files: ["dist"]`, single entry point). Versions before 1.0.0 are no longer
  supported.
