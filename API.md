# API Reference

Base URL: `https://whatihave.xyz`

## Authentication

All endpoints require a Bearer token via the `Authorization` header:

```
Authorization: Bearer inv_<your_api_key>
```

> **Note:** The base URL may redirect. Use `--location-trusted` with curl (or equivalent) to preserve the auth header across redirects.

### Account types

API keys work with **regular accounts**, which sync plaintext portfolio rows to Supabase and can create keys in the app's Security panel. They are unavailable for **secret (end-to-end encrypted)** accounts, which store only an encrypted vault. If a secret account migrates back to a regular account, API keys become available again, but new keys must be created in the app (deleted keys are not restored).

### End-to-end encrypted (secret) accounts

Migrating an account to secret mode deletes its existing `api_keys` rows, so an old key gets `401` `{ "error": "Invalid API key" }`. If a key row still exists for a user who has a `vault_keys` row, authentication fails with `403`:

```json
{
  "error": "API keys are unavailable for end-to-end encrypted accounts"
}
```

Other authentication failures:

| Status | Body | Meaning |
|--------|------|---------|
| `401` | `{ "error": "Invalid API key" }` | Missing, deleted, or unknown API key. |
| `403` | `{ "error": "API keys are unavailable for end-to-end encrypted accounts" }` | Key row exists for an E2E account. |
| `500` | `{ "error": "API key lookup unavailable" }` | `api_keys` lookup failed (not an absent row); never reported as `401`. |
| `500` | `{ "error": "Vault privacy check unavailable" }` | `vault_keys` privacy check failed (fail closed). |

No `403` or `500` path updates the key's `last_used_at`; only successful authentication does.

---

## Portfolios

### List Portfolios

```
GET /api/v1/portfolios
```

**Response** `200 OK`

```json
[
  {
    "id": "uuid",
    "name": "My Portfolio",
    "created_at": "2025-01-01T00:00:00.000Z"
  }
]
```

---

### Create Portfolio

```
POST /api/v1/portfolios
```

**Request Body** (JSON)

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | **yes** | Name of the new portfolio. Max 100 characters, trimmed. Must be unique per user (names are how `POST /transactions` resolves a portfolio). |

**Response** `201 Created`

```json
{
  "id": "uuid",
  "name": "New Portfolio",
  "created_at": "2025-01-01T00:00:00.000Z"
}
```

Errors: `400` invalid name, `409` a portfolio with that name already exists.

```bash
curl -s --location-trusted -X POST https://whatihave.xyz/api/v1/portfolios \
  -H "Authorization: Bearer $WHATIHAVE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"New Portfolio"}'
```

---

### Update Portfolio

```
PUT /api/v1/portfolios/:id
```

**URL Parameters**

| Name | Type | Description |
|------|------|-------------|
| `id` | uuid | Portfolio ID. |

**Request Body** (JSON)

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | **yes** | New name for the portfolio. Same rules as create. |

**Response** `200 OK`

```json
{
  "id": "uuid",
  "name": "Updated Portfolio",
  "created_at": "2025-01-01T00:00:00.000Z"
}
```

Errors: `400` invalid name, `404` not found, `409` name already in use.

---

### Delete Portfolio

```
DELETE /api/v1/portfolios/:id?confirm=true
```

**⚠️ Cascades.** `transactions.portfolio_id` is `on delete cascade`, so deleting a
portfolio **permanently deletes every transaction in it**. There is no undo.

**URL Parameters**

| Name | Type | Description |
|------|------|-------------|
| `id` | uuid | Portfolio ID. |
| `confirm` | `true` | Required. Without it the request is refused. |

**Response** `204 No Content`

Without `confirm=true` the request returns `409` **and deletes nothing**, reporting
what would be lost:

```json
{
  "error": "Deletion requires confirmation",
  "portfolio": "openclaw",
  "transactions": 21,
  "hint": "Repeat the request with ?confirm=true to delete it and all its transactions"
}
```

```bash
curl -s --location-trusted -X DELETE "https://whatihave.xyz/api/v1/portfolios/$ID?confirm=true" \
  -H "Authorization: Bearer $WHATIHAVE_API_KEY"
```

---

## Transactions

### List Transactions

```
GET /api/v1/transactions
```

**Query Parameters**

| Name | Type | Description |
|------|------|-------------|
| `portfolio` | string | Filter by portfolio name. Omit to include all portfolios. |
| `ticker` | string | Filter by ticker symbol. |
| `from` | string | Start date (inclusive), `YYYY-MM-DD`. |
| `to` | string | End date (inclusive), `YYYY-MM-DD`. |

**Response** `200 OK`

```json
[
  {
    "id": "uuid",
    "portfolio_id": "uuid",
    "ticker": "AAPL",
    "type": "buy",
    "date": "2025-06-15",
    "shares": 10,
    "price_at_entry": 150.00,
    "amount": null,
    "currency": null,
    "created_at": "...",
    "updated_at": "..."
  }
]
```

---

### Create Transaction

```
POST /api/v1/transactions
```

**Request Body** (JSON)

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `ticker` | string | **yes** | Ticker symbol, or `_CASH` for cash transactions. |
| `type` | string | **yes** | One of: `buy`, `sell`, `deposit`, `withdraw`. |
| `date` | string | **yes** | Transaction date, `YYYY-MM-DD`. |
| `shares` | number | buy/sell | Number of shares. |
| `price_at_entry` | number | buy/sell | Price per share at time of transaction. |
| `amount` | number | deposit/withdraw | Cash amount. |
| `currency` | string | no | Currency code (e.g. `EUR`, `USD`). |
| `portfolio` | string | no | Portfolio name. Defaults to the first portfolio. |

**Examples**

Buy shares:

```json
{
  "ticker": "AAPL",
  "type": "buy",
  "date": "2025-06-15",
  "shares": 10,
  "price_at_entry": 150.00
}
```

Deposit cash:

```json
{
  "ticker": "_CASH",
  "type": "deposit",
  "date": "2025-06-15",
  "amount": 5000,
  "currency": "EUR"
}
```

**Response** `201 Created`

```json
{
  "id": "uuid",
  "portfolio_id": "uuid",
  "ticker": "_CASH",
  "type": "deposit",
  "date": "2025-06-15",
  "shares": null,
  "price_at_entry": null,
  "amount": 5000,
  "currency": "EUR",
  "created_at": "...",
  "updated_at": "..."
}
```

---

### Delete Transaction

```
DELETE /api/v1/transactions/:id
```

**URL Parameters**

| Name | Type | Description |
|------|------|-------------|
| `id` | uuid | Transaction ID. |

**Response** `204 No Content`

---

## Errors

All error responses return JSON with an `error` field:

```json
{
  "error": "Missing required fields: ticker, type, date"
}
```

| Status | Meaning |
|--------|---------|
| `400` | Bad request (missing/invalid fields). |
| `401` | Missing, deleted, or invalid API key. |
| `403` | API keys are unavailable for end-to-end encrypted accounts. |
| `404` | Resource not found. |
| `405` | Method not allowed. |
| `500` | Internal server error, or `api_keys`/`vault_keys` lookup unavailable. |
