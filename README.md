# Investo

**Try it now at [whatihave.xyz](https://whatihave.xyz)**

An investment portfolio simulator that uses real market data from Yahoo Finance. Build a virtual portfolio by recording buy/sell transactions and track performance over time.

> **Disclaimer:** Investo is a simulation tool only. No real money is involved — it does not execute any actual trades or connect to any brokerage. All transactions are virtual records used to simulate portfolio performance against real historical market data.

![Investo](investo.png)

## Features

### Core
- **Transaction Ledger** — Record buy/sell transactions for stocks and deposit/withdraw for cash
- **Real Market Data** — Historical prices fetched from Yahoo Finance API
- **Bank Account Tracking** — Track cash deposits and withdrawals alongside your investments
- **Performance Stats** — Total return, annualized return, and max drawdown per asset
- **Hide from Net Worth** — Toggle visibility of specific assets in your net worth calculations

### AI-Powered
- **AI Quick Add** — Natural language transaction input:
  - `"bought google 1/1/2025 $1000"`
  - `"sold half of my apple 6 months ago"`
  - `"deposit $5000 to bank"`
- **AI Insights** — Get intelligent portfolio analysis that considers both your stock performance and cash position for holistic financial health assessment

### Visualization
- **Interactive Charts** — Multiple chart views with time range filters (24H, 1W, 1M, 6M, YTD, 5Y, ALL):
  - Net worth over time
  - Stock performance comparison
  - Asset allocation (pie chart)
  - Deposits vs value
  - Returns by asset
  - Individual asset price history
  - Bank balance over time
- **Chart Categories** — Switch between All, Stocks, and Bank views
- **Buy/Sell Markers** — Visual indicators on charts with click-to-toggle legend

### Data Management
- **CSV Import/Export** — Bulk import transactions or export your portfolio
- **Cloud Sync** — Sign in with Google to sync across devices (via Supabase): choose a regular account (plaintext sync + API keys) or a secret account (end-to-end encrypted vault)
- **Local Persistence** — Guests are saved in `localStorage`; secret accounts keep an encrypted local cache of ciphertext + wrapped keys for offline unlock (no plaintext or data key is stored locally); regular accounts keep no local portfolio cache
- **JSON Backup Export** — Download the full decrypted vault as JSON; restoring is manual and outside the app (no in-app restore flow)
- **Dark Mode** — Synced across devices for signed-in users (stored as a low-sensitivity profile preference)

## Account Types and End-to-End Encryption (Signed-In Cloud Sync)

Signed-in accounts have two modes. New accounts choose one before creating data; existing plaintext accounts choose at next sign-in.

- **Regular account:** portfolio data (`portfolios`, `assets`, `transactions`) syncs to Supabase as plaintext, so the server and database can read it. No passphrase, Web Crypto, or offline cache is required. API keys are available from the Security panel.
- **Secret account:** portfolio data is stored as a single encrypted vault in Supabase. Only a client holding your key can read portfolio names, assets, and transactions. API keys are unavailable.

### Secret account details

- **How it works:** your vault is a gzip-compressed JSON document encrypted with AES-256-GCM under a random data encryption key (DEK). The DEK is wrapped with a key derived from your passphrase using PBKDF2-SHA256 (600,000 iterations) and separately wrapped with a key derived from a one-time 32-character recovery code. The server never receives your passphrase, DEK, recovery code, or plaintext portfolio contents.
- **Passphrase and recovery code:** the passphrase must be 12–1024 Unicode code points (NFC-normalized). If you lose **both** the passphrase and the recovery code, the vault is **unrecoverable** — the service cannot reset it. Weak passphrases can be brute-forced offline from the wrapped key, so use a long passphrase. Recovery-code unlock is online-only.
- **Changing the passphrase does not rotate the DEK.** It only re-wraps the same DEK, so it does not revoke other unlocked devices and does not invalidate previously cached local copies on other devices. A device that stays offline with its old cache/keys can still unlock that cached copy with the **old passphrase** indefinitely; the old passphrase stops working there only after the device reconnects and refreshes `vault_keys`. A leaked DEK is not fixed by a passphrase change.
- **Google account deletion:** key binding includes your Supabase `user_id`. Deleting your Google account and signing up again with the same email creates a **new `user_id`**, so the old vault and passphrase cannot be recovered.
- **API keys:** `/api/v1` is unavailable for secret accounts. Existing API keys are deleted on migration (old keys return `401`; a surviving key row for a secret account returns `403`). The in-app API key panel is available only for regular accounts.
- **Migration:** existing plaintext accounts choose **Keep regular** or **Migrate to secret** at next sign-in (or sign out without choosing). A regular account can also migrate later from Security → **Migrate to secret**. Migration deletes plaintext rows and API keys, but historical plaintext can remain in Postgres WAL, PITR history, and existing backups. Accounts that never migrate keep plaintext rows until they do. A secret account can switch to a regular account from Security → **Migrate to regular account**: the vault is decrypted on this device and written to plaintext rows, then the encrypted vault/keys and this device's encrypted cache are deleted. This removes end-to-end encryption going forward; old encrypted backups and WAL history are unaffected, and previous API keys are not restored.
- **Encrypted local cache and offline unlock:** secret-account devices keep only ciphertext, wrapped key material, and low-sensitivity profile preferences in `localStorage`; no plaintext and no DEK are stored. Page refresh requires the passphrase again. With a valid cache, unlocking can work offline; recovery unlock always requires the server. Regular accounts keep no portfolio cache and stay in memory until synced. UI layout state (panel flags, active/checked portfolios) is per-device `localStorage` and is not synced. Sync writes are debounced (~400 ms) and asynchronous, so edits made immediately before an abrupt tab close/kill can be lost.
- **Size limits:** secret-account vault plaintext JSON must be ≤ **5,000,000 UTF-8 bytes** and the encrypted base64 ciphertext must be ≤ **400,000 characters**. Above either limit the app shows "Vault too large", skips network save, and offers Download backup; edits remain enabled while over limit. Cached pending snapshots up to 4,000,000 ciphertext characters remain decryptable locally.
- **Browser support:** secret-account setup/unlock requires `crypto.subtle`, `CompressionStream`, and `DecompressionStream`. Unsupported browsers block secret-account screens; regular accounts (aside from creating API keys) and guest mode still work.

### What the server and third parties still see

E2E encryption hides vault contents from the database, but not everything leaves your device:

- **Server metadata:** Google account identity (email, avatar, user id via Supabase Auth); `profiles.dark_mode` and `profiles.display_currency`; vault ciphertext, its size, version counter, and save timestamps; wrapped key material and its timestamps (revealing when the passphrase/recovery code changed); request metadata (IP, user agent) and auth events.
- **Market data (automatic):** through Vercel to Yahoo Finance: every ticker in your checked portfolios, the oldest transaction date minus 30 days, `EURUSD=X` on load and checked-set changes, shares-mode on-demand chart fetches (ticker + dates), intraday price-picker lookups (ticker + date), per-ticker live quotes, typed search names, and AI-extracted asset names from quick-add. This traffic is not hidden by the vault.
- **Vercel Analytics:** page-view/performance telemetry is sent to Vercel independently of Supabase (no vault content or tickers are passed). It stays enabled for signed-in users.
- **Screenshots:** images you explicitly share are uploaded to a public capability URL.
- **AI features (user-initiated):** payloads transit Vercel (Vercel request logs may retain bodies), Supabase, and OpenAI:
  - Quick-add sends your prompt, current date, and every selected holding's ticker, name, and current value in its native currency (hidden holdings are sent with value `0`; the bank balance is sent as `_CASH`).
  - Insights sends each visible asset's name, ticker, value, return, and drawdown, plus net worth, stock totals, and bank balance/deposits/withdrawals. Hidden assets are excluded.
  - Statement import sends the uploaded file (base64 PDF/image, or raw text which the UI does not use) and current date; no portfolio context is sent. It is called directly with your signed-in user JWT.
- **AI relay behavior:** `/api/ai/[fn]` is a public, unauthenticated proxy (guests have no account). Missing `Origin` is treated as same-origin for guest access. Its IP rate limit is best-effort and per-instance: it uses the platform `x-real-ip` header when present, else the **last** `x-forwarded-for` entry (never the first, client-spoofable entry), and can be bypassed by cold starts, multiple instances, or header spoofing — it is **not a security boundary**. Captcha/edge rate limiting is out of scope. `parse-statement` requires a signed-in user JWT and an explicit allowlisted `Origin`; service role is rejected. It has **no per-user rate limit**, so a leaked user JWT can send unbounded documents to OpenAI and incur unbounded spend.
- **Backups:** Export JSON from the app is a decrypted full-vault file (including unchecked portfolios, transactions, and price overrides) with an unencrypted-file warning. **There is no in-app restore flow**; restoring from JSON backup is manual and out of scope. CSV export remains available for normal use but is not a full backup.

## Tech Stack

- React 19 + Vite
- Tailwind CSS 4
- Recharts
- Supabase (auth + storage)
- Lucide React icons

## Getting Started

```bash
npm install
npm run dev
```

### Environment Variables

For cloud sync, create a `.env` file:

```
VITE_SUPABASE_URL=your-supabase-url
VITE_SUPABASE_ANON_KEY=your-supabase-anon-key
```

Cloud sync is optional. **Guest mode** (no account) stores the portfolio only in `localStorage` and works fully offline. **Regular signed-in accounts** store plaintext rows in Supabase and require network access to load or save changes. **Secret signed-in accounts** store only an encrypted local cache (ciphertext + wrapped keys) and can unlock it offline with their passphrase once a valid cache exists; recovery unlock requires network access, and page refresh requires the passphrase again.

### AI Features Setup (Optional)

The AI-powered features use OpenAI and require deploying Supabase Edge Functions:

1. Get an OpenAI API key from [platform.openai.com](https://platform.openai.com/api-keys)
2. Deploy the functions:

```bash
npx supabase login
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase secrets set OPENAI_API_KEY=YOUR_KEY
npx supabase functions deploy parse-transaction
npx supabase functions deploy generate-insights
npx supabase functions deploy parse-statement
```

- **AI Quick Add** (`parse-transaction`): without this function, the app falls back to a basic regex-based parser that works offline with limited capabilities. See the disclosures above for what it sends.
- **AI Insights** (`generate-insights`): without this function, the Insights button will not appear.
- **Statement Import** (`parse-statement`): requires a signed-in user JWT and an allowlisted `Origin`; service-role calls are rejected. It has no per-user rate limit (see the disclosure above).

See [supabase/functions/README.md](supabase/functions/README.md) for detailed setup instructions.

## API

Investo exposes a REST API for managing portfolios and transactions programmatically. See the full [API Reference](API.md). API keys are available for regular accounts and can be created in the app's Security panel. They are unavailable for secret (end-to-end encrypted) accounts: existing keys are deleted on migration (old keys return `401`; a surviving key row for a secret account returns `403`), and the in-app API key panel is hidden for secret accounts.

## Deployment

Deployed on [Vercel](https://vercel.com). The `vercel.json` config proxies Yahoo Finance API requests to avoid CORS issues in production.

## License

MIT
