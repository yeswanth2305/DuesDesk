# DuesDesk

DuesDesk is a local invoicing and payments app with a React frontend and an Express and MongoDB backend.

## Problem statement

Small businesses need to issue GST invoices and track what customers still owe. Manual records make partial payments and retries hard to reconcile. DuesDesk keeps the invoice balance and payment history in one workspace and applies each payment once.

## Features

- Business registration and sign-in with JWT-protected workspaces.
- Tenant-scoped customer records with create, edit, and archive actions.
- GST invoice creation, line-level tax previews, and invoice details.
- Full and partial payment recording with idempotent retries and overpayment prevention.
- A live dashboard showing original invoice totals, collections, and amounts outstanding, including late fees in the latter two.
- Business-specific late-payment policies, invoice term snapshots, and audited amendments.
- Scheduled and manual reminders, payment and late-fee notifications, and customer notification history. SMS dispatch requires configuration.

## MERN stack and architecture

| Layer | Technology and role |
| --- | --- |
| Frontend | React, React Router, Vite, and Axios handle the UI, protected routes, and API calls. |
| API | Node.js and Express expose authentication, customer, invoice, and payment routes. |
| Database | MongoDB and Mongoose store tenant-scoped records. The local replica set enables transactions. |
| Verification | Node.js test runner, Playwright, and Microsoft Edge exercise the API and browser workflows. |

The frontend sends the bearer token with API requests. The backend verifies the token and uses its subject to scope customer, invoice, and payment operations. Monetary values are stored as integer paise. Recording a payment conditionally debits the invoice and inserts a receipt in the same transaction. A business-scoped unique idempotency key protects retries.

```mermaid
flowchart LR
    Browser["React frontend"] -->|"Axios /api via Vite in development"| API["Express API on Node.js"]
    API -->|"Verifies JWT and scopes protected routes"| Routes["Customers, invoices, payments, settings"]
    Routes -->|"Mongoose reads and MongoDB transactions"| DB[("MongoDB replica set<br/>Business data and notification outbox")]
    Worker["Billing scheduler in the API process"] -->|"Assesses fees and claims notification jobs"| DB
    Worker -->|"Post-commit SMS when configured"| Gateway["MSG91 or compatible gateway"]
```

## AI development experience with Code0

Code0 was used as a reviewer at five stages of development. Its findings helped turn review feedback into specific fixes and regression checks. Codex implemented the fixes and ran the verification described below.

### Code0 Activity 1 — Architecture Review

**Completed.** Code0 reviewed the architecture and recommended verified JWT ownership, tenant-scoped queries, MongoDB replica-set transactions, conditional invoice debits, idempotency keys, and integration coverage. It also identified gaps in the APIs, frontend token handling, and GST and paise support.

**Codex verified the starting point and implemented the backend.** The original Express app exposed only `GET /api/health`, Mongoose connected to MongoDB on port 27017, and the running server reported no replica-set name. The Axios client configured a base URL only. The backend had no customer, invoice, payment, GST, or authentication implementation. Codex added the APIs, Windows replica-set startup script, integer paise calculations, and integration tests.

### Code0 Activity 2 — MongoDB Integration Review

**Completed.** Code0 reviewed the implemented backend. It found the local replica set appropriate, verified that tenant ownership comes from the JWT, and reviewed the atomic invoice balance update and payment insert. Code0 confirmed that the six previously reported integration tests covered concurrent overpayment, idempotency, and rollback. It recommended service and schema validation of payment amounts, authentication rate limiting, and verification of the configured replica-set name.

Codex implemented those three recommendations and built the React frontend. Registration and login share a limit of 20 requests per IP per 15 minutes in the local API process. The API verifies the MongoDB replica-set name at startup, defaulting to `duesdesk-rs`. For a differently named replica set, set `MONGODB_REPLICA_SET` and the URI's `replicaSet` option to the expected name.

### Code0 Activity 3 — End-to-End Application Review

**Completed.** Code0 reviewed the implementation, ran the backend suite, and reported that all eight tests passed. Code0 identified three issues and recommended browser checks for exact GST, partial-payment dashboard totals, and mobile invoice pages.

| Code0 finding | Codex fix |
| --- | --- |
| Invoice descriptions containing only whitespace passed browser validation. | The preview trims and validates each description, identifies the invalid item, and blocks submission until the description is valid. |
| Unmatched API routes could return an HTML 404 response. | The final API middleware returns HTTP 404 with `{"error":"API route not found."}` through the existing JSON error handler. |
| A payment conflict left the visible balance and payment history stale. | HTTP 409 clears the failed payment intent, displays the API error, and reloads the invoice and payment history. |

Codex ran the updated backend suite (9 passed), the Edge suite (7 workflow checks passed, 8 including the suite), and the production build. The browser coverage verifies ₹100.00 plus 18% GST totals ₹118.00, a ₹50.00 partial payment leaves ₹68.00 outstanding on the dashboard, and the invoice form and details fit a 390-pixel viewport. A payment recorded through a second request forces a real 409 in the browser and verifies that the refreshed balance and history allow full settlement.

### Code0 Activity 4 — Regression Verification

**Completed.** Code0 independently confirmed all three Activity 3 fixes. Whitespace-only invoice descriptions are rejected, unmatched API routes return a JSON 404, and a payment conflict refreshes the invoice balance and history. Code0 reported 9 passing backend tests and 7 passing Edge workflows.

Codex reran the frontend production build, backend suite, and Edge workflows before the final review. The build succeeded, all 9 backend tests passed, and all 7 Edge workflows passed. Node reports 8 browser passes because it counts the enclosing suite. Codex checked the Git index and unignored project files for common credential patterns and confirmed the ignore rules cover local environment files, dependencies, and generated output.

### Code0 Activity 5 — Final Submission Review

**Completed.** Code0 confirmed that the application worked in the scenarios it tested and identified the empty Git index as a submission blocker. Codex added the assertive smoke test, captured screenshots from the application, reran final verification, and resolved the staging blocker. Later Code0 review findings led Codex to align the notification-history index with its sort order, start the scheduler after the API binds, and clarify the dashboard totals. The approved 53-file submission was committed locally as the initial release.

## Installation and environment setup on Windows

Use Node.js 24, npm, and MongoDB Community Server with `mongod.exe` and `mongosh.exe` on PATH. Microsoft Edge is required for the browser tests. Open PowerShell at the repository root.

Start the local MongoDB replica set:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-mongo-replica.ps1
```

Expect `MongoDB replica set duesdesk-rs is PRIMARY on 127.0.0.1:27018.` The script uses loopback-only storage in `.mongodb/` and initializes one voting member. Run it again after rebooting. A standalone MongoDB instance can run separately on port 27017. The replica set enables the multi-document transactions used for payments and notification jobs. [MongoDB replication documentation](https://www.mongodb.com/docs/manual/replication/) · [Mongoose transaction documentation](https://mongoosejs.com/docs/transactions.html)

Create the local environment files from the templates and install the locked dependencies. These commands preserve existing environment files. The server secret is generated locally and written directly to its ignored file.

```powershell
if (-not (Test-Path .\server\.env)) {
    $secret = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
    if ($LASTEXITCODE -ne 0 -or $secret -notmatch '^[a-f0-9]{64}$') { throw 'JWT secret generation failed.' }
    $settings = Get-Content .\server\.env.example -Raw -Encoding UTF8
    [IO.File]::WriteAllText((Join-Path (Get-Location) 'server/.env'), ($settings -replace '(?m)^JWT_SECRET=.*$', "JWT_SECRET=$secret"))
}
if (-not (Test-Path .\client\.env)) {
    Copy-Item -LiteralPath .\client\.env.example -Destination .\client\.env
}
npm.cmd --prefix .\server ci
npm.cmd --prefix .\client ci
```

The server template uses port `3000` and `mongodb://127.0.0.1:27018/duesdesk?replicaSet=duesdesk-rs`. The client template sets `VITE_API_URL=/api` and `API_PROXY_TARGET=http://localhost:3000`. SMS dispatch is disabled in the server template. Keep server credentials in `server/.env` and use [.env.example](server/.env.example) for the variable names.

## Run the backend

From the repository root in the first PowerShell terminal:

```powershell
Set-Location .\server
npm.cmd start
```

Expect `DuesDesk API listening on port 3000; MongoDB connected.` For server watch mode, use `npm.cmd run dev` in the server directory.

## Run the frontend

From the repository root in a second PowerShell terminal:

```powershell
Set-Location .\client
npm.cmd run dev
```

Open the local Vite URL `http://localhost:5173/`. Vite proxies `/api` to the backend. With both terminals running, check the connection from PowerShell:

```powershell
Invoke-RestMethod 'http://localhost:5173/api/health'
```

Expect `status: ready` and `database: connected`.

## Backend tests and production build

With the replica set running, use PowerShell from the repository root:

```powershell
npm.cmd --prefix .\server test
npm.cmd --prefix .\client run build
```

The backend suite reports 23 passing tests. MongoDB error code 121 in the test output is the deliberately triggered rollback case. Vite writes the production build to `client/dist/`.

## Run the browser workflow tests

Run from the repo root with server and client dependencies installed and Microsoft Edge available. The runner uses dedicated local ports and cleans up its temporary test database.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-mongo-replica.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\test-frontend.ps1
```

The suite covers login and session handling, customer CRUD and consent, invoice and GST workflows, partial and full payments, retry recovery, dashboard totals, mobile layout, late-payment settings, terms amendments, reminders, and notification history. Node reports nine passing tests, counting the browser suite and its eight workflow checks.

```text
ℹ tests 9
ℹ pass 9
ℹ fail 0
```

## Demo workflow

1. Sign up, create a customer, and issue a ₹100.00 invoice with 18% GST. The total should be ₹118.00.
2. Record a ₹50.00 payment. The invoice should show **Part paid**, one receipt, and ₹68.00 outstanding. The dashboard should show ₹118.00 invoiced, ₹50.00 collected, and ₹68.00 outstanding.
3. Select **Use full balance** and record the remaining ₹68.00. The invoice should show **Paid**, two receipts, and a zero balance.

## Screenshots

Captured in Microsoft Edge from the baseline production preview using demo records.

**Dashboard with one partially paid invoice**

![DuesDesk dashboard showing ₹118.00 invoiced, ₹50.00 collected, and ₹68.00 outstanding](docs/screenshots/dashboard.png)

**Invoice details and payment history**

![DuesDesk invoice showing 18% GST, one ₹50.00 payment, and ₹68.00 outstanding](docs/screenshots/invoice-payment.png)

## PowerShell smoke test

With the API running, open PowerShell in the repository root. The script creates a disposable demo business, customer, invoice, and payment in the configured database.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\smoke-test.ps1
$LASTEXITCODE
```

Expected output:

```text
API status = ready
Invoice total (paise) = 11800
First payment HTTP status = 201
Balance after first payment (paise) = 6800
Repeated payment HTTP status = 200
Balance after retry (paise) = 6800
Payment records for the idempotency key = 1
Smoke test passed.
0
```

An unexpected response or failed assertion prints an error and exits with code 1. The script accepts `-Api` when the API runs on a different local URL.

## Final submission verification

| Check | Result |
| --- | --- |
| Backend integration tests (`npm.cmd test` in `server`) | 23 passed, 0 failed. Includes mocked MSG91 acceptance, rejection, timeout, and replay protection. |
| Edge browser workflows (`scripts/test-frontend.ps1`) | 8 workflows passed. Node reports 9 passes and 0 failures, including the suite. Outbound SMS was disabled. |
| Frontend production build (`npm.cmd run build` in `client`) | Passed |
| PowerShell smoke test (baseline submission) | Passed all assertions against the replica-set-backed API. An intentionally incorrect balance returned exit code 1. |

## API

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/api/health` | Database connection status |
| POST | `/api/auth/register` | Create a business with `name`, `email`, and `password`. Returns a bearer token. |
| POST | `/api/auth/login` | Sign in with `email` and `password`. Returns a bearer token. |
| GET, POST | `/api/customers` | List or create customers. Create requires `name`, with optional `email` and `phone`. |
| GET, PATCH, DELETE | `/api/customers/:customerId` | Read, update, or archive a customer. Archiving retains existing invoice references. |
| GET, POST | `/api/invoices` | List or create invoices. Create requires `customerId` and `items`. |
| GET | `/api/invoices/:invoiceId` | Read an invoice and its balance. |
| GET, POST | `/api/invoices/:invoiceId/payments` | List payments or record a payment with `amountPaise` and the `Idempotency-Key` header. |

Customer, invoice, and payment routes require `Authorization: Bearer <token>`. Tokens expire in one hour. The verified JWT subject supplies the `businessId` for each protected operation. Access to a different business's record returns `404`.

Each invoice line uses `description`, an integer `quantity`, a tax-exclusive integer `unitPricePaise`, and an integer `gstRateBps` supplied by the caller. For example, 18% is 1800 basis points. The backend rounds each line's GST half-up to the nearest paise and sums the rounded lines. It stores total GST for this MVP.

Payment creation returns `201`. Replay with the same business, key, invoice and amount returns the original receipt with `200`. A different invoice or amount for an existing key returns `409`, as does an overpayment. The balance update and payment insert commit in one transaction.

The integration tests use a temporary database on the local replica set and cover authentication, tenant isolation, GST rounding, concurrent payments, idempotency, and rollback.

## Payment notifications, reminders, and late fees

### Owner and customer setup

1. In **Customers**, enter a mobile number and record the customer's opt-in for billing SMS. Use an E.164 number or a 10-digit Indian mobile number. The app binds consent to the normalized number, rechecks it before dispatch, and skips archived customers or revoked consent. Keep the consent evidence and fulfill the messaging provider's sender and template requirements before enabling live SMS.
2. In **Settings → Late Payment Settings**, choose disabled, fixed INR, or a percentage of unpaid principal. Set a grace period, one-time/daily/monthly frequency, and a maximum accumulated fee. The default is disabled.
3. Issue a dated invoice and review its displayed terms. The invoice keeps its own terms even after business settings change. To amend a dated invoice with unpaid principal, review the replacement terms and record the reason and the customer's acceptance reference. The audit stores previous and new terms and queues an SMS when the customer has opted in. The acceptance reference is entered by the owner.
4. Use **Send reminder** from invoice details for a manual reminder, or **Notification history** from the customer directory to see scheduled times, confirmed send times, recipients, messages and provider status.

### Scheduling and amounts

- The API runs the billing worker every 15 seconds while it is running. Reminder jobs persist in MongoDB. Automatic stages are 09:00 Asia/Kolkata three days before, one day before, on the due date, and one day after. The overdue stage is a single reminder. Manual requests reuse one job per invoice per Kolkata day. Expired upcoming stages are skipped so a restart cannot send a burst of outdated notices. Each reminder checks the current balance and consent.
- A fee can first apply at the start of the day after the due date and all grace days have elapsed in Asia/Kolkata. Monthly fees follow the first eligible day of the month, using the last day of shorter months. After an outage, the worker resumes in the current eligible period. It does not back-charge missed periods.
- Fees use the unpaid principal at assessment, round percentage amounts to paise, stop at the cap, and never accrue once the principal is paid. Payments reduce principal first and then outstanding fees. The invoice and fee audit show the original total, total received, unpaid principal, assessed fees, and total payable separately.
- Payment confirmation and late-fee jobs commit with their corresponding database records. Dispatch occurs after commit. The generic gateway retries eligible transient failures with an idempotency key. MSG91 records ambiguous outcomes as `unconfirmed` for reconciliation. Payment replays reuse their receipt and do not create another notification.

### SMS provider configuration

SMS dispatch is disabled by default. Live delivery through MSG91 requires a backend Authkey, a mapped sender, and DLT-approved message templates. The MSG91 setup below describes how to enable it in an isolated instance.

For the generic gateway, set `SMS_PROVIDER=gateway` in `server/.env` and supply `SMS_GATEWAY_URL`, `SMS_GATEWAY_TOKEN`, and `SMS_SENDER`. `BILLING_SCHEDULER_ENABLED=false` disables both dispatch and automatic fee assessment. With dispatch disabled and the scheduler enabled, fee assessment continues and notifications remain queued. When dispatch is configured, the worker skips reminders whose delivery window has expired.

The app calls an HTTPS SMS gateway or adapter using a bearer credential, the `Idempotency-Key` header, and JSON `{ to, sender, message }`. The gateway must deduplicate requests by key, including ambiguous network retries, and retain that guarantee through the retry window. Return JSON with a stable `reference` and a `status` of `accepted`, `sent`, `delivered`, `failed`, or `undelivered`. A `sentAt` timestamp is optional. An accepted request displays as accepted without a sent timestamp. The adapter records the gateway's synchronous response and does not fetch later delivery updates. Tests use mocked SMS or disable dispatch entirely.

### MSG91 (Indian domestic SMS)

DuesDesk uses MSG91's current [Send SMS API](https://docs.msg91.com/en/sms/send-sms), `POST https://control.msg91.com/api/v5/flow`, with the `authkey` header and an approved MSG91 `template_id`. The request uses one recipient with its country code and template variables. MSG91's template supplies the mapped sender ID. The raw-message gateway above remains available through `SMS_PROVIDER=gateway`.

#### Account setup

1. Enable SMS in your MSG91 account. In **Authkey**, create a key for SMS and whitelist the backend's outbound IP if IP security is enabled. Keep the key in the backend's ignored `server/.env`. [MSG91 Authkey instructions](https://msg91.com/help/api/where-can-i-find-my-authentication-ke)
2. For Indian domestic SMS, obtain the approved DLT Principal Entity ID and PE–TM chain, register an approved header, and map that header and PE ID in MSG91. Apply for the appropriate service template category. MSG91 directs non-bank transactional service messages to **Service Implicit** when their use is purely transactional. [MSG91 DLT process](https://msg91.com/en/help/dlt-registration-in-india/dlt-process) · [Sender ID mapping](https://msg91.com/en/help/dlt-registration-in-india/map-your-dlt-entity-pe-id-with-dlt-approved-header-sender-id) · [Content approval](https://msg91.com/en/help/dlt-registration-in-india/get-approval-for-your-sms-content-on-dlt-platform)
3. Approve and map the four message templates below. Use the exact approved body and mapped sender in MSG91, then copy each **MSG91 Template ID** from a template verified by DLT. A DLT content template ID belongs in the MSG91 template mapping. [MSG91 template setup](https://msg91.com/en/help/template/how-to-create-flow-id-to-send-sms-via-api)

Use the case-sensitive MSG91 variable names `invoice` and `details`. Register the equivalent DLT placeholders with your carrier's alphanumeric tagging rules. DuesDesk checks that each value contains 1–40 ASCII letters or digits before sending. It compacts spaces and punctuation in names for the SMS invoice identifier, and fails before a network call if a value still exceeds the variable limits or contains unsupported characters. The original billing records retain the full customer name. If your approved brand or template copy differs from the examples, align the application template definitions with the verified text before activation. [MSG91 variable tagging](https://msg91.com/en/help/dlt-registration-in-india/variable-tagging-on-dlt-sms-templates) · [DLT content template FAQ](https://msg91.com/help/dlt-registration-in-india/dlt-content-template-faqs)

| Backend variable | Exact MSG91 template text |
| --- | --- |
| `MSG91_PAYMENT_TEMPLATE_ID` | `DuesDesk payment for ##invoice##. Paise received R, total T, due D. IST DDMMYYHHMM: ##details##. Thank you.` |
| `MSG91_REMINDER_TEMPLATE_ID` | `DuesDesk reminder for invoice ##invoice##. Outstanding B in paise and due date D in IST YYMMDD: ##details##. Please review.` |
| `MSG91_LATE_FEE_TEMPLATE_ID` | `DuesDesk late fee for ##invoice## because principal remained unpaid after grace. Fee F and payable P in paise: ##details##. Thank you.` |
| `MSG91_TERMS_TEMPLATE_ID` | `DuesDesk agreed late-payment terms for ##invoice##. F fixed paise, R rate bps, G grace days, C cap paise: ##details##. Please review.` |

Example values for template approval are `DemoRef12345678` for the invoice and `R5000T11800D6800At1312262207`, `B6800D261213`, `F600P6600`, or `F500G2C2000Daily` for the four details fields. A reminder without a due date uses `DNA` as its date segment. Disabled terms use `Disabled`.

#### Safe activation

- Set `SMS_PROVIDER=msg91` and populate `MSG91_AUTH_KEY` and the four IDs above in `server/.env`. Keep `MSG91_DISPATCH_ENABLED=false` during setup. These are DuesDesk settings. The endpoint is fixed in code, and MSG91's mapped template supplies the sender without a separate runtime sender setting.
- For a separately approved live check, point a separate API instance at an isolated MongoDB database. Set `MSG91_DISPATCH_DATABASE` to that exact database name and set `MSG91_DISPATCH_NOT_BEFORE` to the UTC start of the test, such as the output of `[DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')` in PowerShell. Only jobs created at or after that time are eligible. Create the test job after the cutoff.
- Enable `MSG91_DISPATCH_ENABLED=true` only in that isolated instance, with the billing scheduler enabled and an explicitly opted-in test number. Keep the development configuration disabled. The adapter does not start on a database name that differs from the configured dispatch database.
- A successful API response records `accepted` and the MSG91 request ID. A timeout, malformed acknowledgment, or interrupted send lease becomes `unconfirmed` and is excluded from automatic resend. Use the stored `CRQID` or provider request ID to reconcile in MSG91 reports. CRQID is a tracking field. DuesDesk does not treat it as a provider-side deduplication guarantee. Delivery confirmation remains in MSG91 reports. [MSG91 CRQID guide](https://msg91.com/en/help/integration-guides/crqid-in-sms) · [MSG91 SMS logs](https://docs.msg91.com/en/sms/sms-logs)

### Collections API

All routes below require a business JWT.

| Method | Path | Purpose |
| --- | --- | --- |
| GET, PUT | `/api/settings/late-payment` | Read or save the owner's policy with `mode`, `fixedPaise` or `rateBps`, `graceDays`, `frequency`, and `maxPaise`. |
| POST | `/api/invoices` | Supply `dueDate` as a Kolkata calendar date. For enabled late fees, also provide the displayed `disclosedLatePolicy` to detect settings changes before issue. |
| GET | `/api/invoices/:invoiceId/late-fees` | List individual assessments and amendments. |
| POST | `/api/invoices/:invoiceId/late-terms` | Amend with `terms`, `reason`, `accepted: true`, and `acceptanceReference`. |
| POST | `/api/invoices/:invoiceId/reminders` | Schedule a consent-checked manual reminder. |
| GET | `/api/customers/:customerId/notifications` | Read the customer's notification history, scoped to the authenticated business. |

Existing invoices with no fee snapshot keep fees disabled. Invoices without a due date have no automatic reminder schedule. Existing invoice and payment amounts are preserved.

## Known limitations

- The Windows replica set has one member and is intended for local development. Authentication rate limiting runs in the API process.
- The MVP uses INR and accepts the GST rate for each invoice item. It stores aggregate GST and supports no automated tax classification, CGST/SGST/IGST breakdown, or filing workflow.
- Payments are recorded manually. The app provides no payment gateway integration or fund transfer.
- MSG91 integration covers Indian domestic SMS. Delivery reports are checked in MSG91. The app records synchronous acceptance and provider references.
