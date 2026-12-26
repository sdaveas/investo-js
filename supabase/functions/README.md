# Investo AI Edge Functions

This directory contains the Supabase Edge Functions that power Investo's AI features:

- `parse-transaction` — natural-language quick-add parsing (OpenAI)
- `generate-insights` — portfolio insights (OpenAI)
- `parse-statement` — PDF/image/text statement parsing (OpenAI; requires a signed-in user JWT)

All three use `OPENAI_API_KEY`.

## Setup

### 1. Get an OpenAI API Key

1. Go to https://platform.openai.com/api-keys
2. Create an API key and copy it

### 2. Configure Local Environment

```bash
# Create .env.local file
cp .env.local.example .env.local

# Edit .env.local and add your OpenAI API key
# OPENAI_API_KEY=YOUR_KEY_HERE
```

### 3. Deploy the Functions

```bash
# Login to Supabase
npx supabase login

# Link to your project
npx supabase link --project-ref ixgezwdscbkiiqzsrcyu

# Set the secret in production
npx supabase secrets set OPENAI_API_KEY=YOUR_KEY_HERE

# Deploy the functions
npx supabase functions deploy parse-transaction
npx supabase functions deploy generate-insights
npx supabase functions deploy parse-statement
```

`ALLOWED_ORIGINS` (comma-separated) optionally overrides the default allowlist `https://whatihave.xyz,http://localhost:5173`.

### 4. Test Locally (Optional)

```bash
# Start Supabase locally
npx supabase start

# Serve a function locally
npx supabase functions serve parse-transaction --env-file supabase/.env.local

# Test it
curl -i --location --request POST 'http://127.0.0.1:54321/functions/v1/parse-transaction' \
  --header 'Authorization: Bearer YOUR_ANON_KEY' \
  --header 'Content-Type: application/json' \
  --data '{
    "prompt": "sold half of my google 6 months ago",
    "currentDate": "2026-02-22",
    "portfolio": {
      "GOOGL": {
        "name": "Alphabet Inc",
        "currentValue": 5000
      }
    }
  }'
```

## Features

The AI parser can understand:

- **Natural language**: "sold half of my google 6 months ago"
- **Relative dates**: "yesterday", "last week", "6 months ago", "last quarter"
- **Fractions**: "half", "quarter", "third", "all"
- **Various phrasings**: "bought some Tesla", "offloaded my Apple", "dumped MSFT"
- **Portfolio context**: Knows your current holdings

## Auth, origin, and relay behavior

- **`parse-transaction` and `generate-insights`** are public via the `/api/ai/[fn]` Vercel proxy so guests can use them. They accept either a signed-in user or the service-role key (used by the proxy) and require an allowlisted `Origin`; missing `Origin` is treated as same-origin for guest access.
- **`/api/ai/[fn]` proxy** is public and has no user authentication of its own. Its IP limiter is best-effort and per-instance: it keys on the platform `x-real-ip` header when present, else the **last** `x-forwarded-for` entry (never the first, client-spoofable entry). It resets on cold starts, can be bypassed across instances or by header spoofing, and is **not a security boundary**. Captcha/edge rate limiting is out of scope. Proxy requests transit Vercel, and Vercel request logs may retain bodies.
- **`parse-statement`** is called directly by the signed-in web client with the user's Supabase JWT; it requires `requireUser(req)` only and an **explicit allowlisted `Origin`** (missing or non-allowlisted `Origin` → `403 { "error": "Forbidden origin" }`). Service-role tokens are rejected with `401 { "error": "Unauthorized" }`. It has **no per-user rate limit**: a leaked user JWT can send unbounded base64 documents to OpenAI and incur unbounded spend (accepted residual risk until a per-user limiter is added).

## Cost

Usage is billed by OpenAI for `gpt-4o-mini` (text/PDF) and `gpt-4o` (images) in `parse-statement`, and by the models configured in `parse-transaction`/`generate-insights`. See pricing: https://openai.com/api/pricing/
