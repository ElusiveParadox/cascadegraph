# Running CascadeGraph for free

Replit is no longer required. AI extraction and sign-in are optional and off
until you configure them.

## On your own machine

Needs Node 24 or newer and [uv](https://docs.astral.sh/uv/). uv downloads
Python 3.13 if it is missing.

```sh
./scripts/run-local.sh
```

Open http://127.0.0.1:8000. History is stored in `cascadegraph.sqlite3` in the
project folder and expires after 24 hours. To use a local PostgreSQL instead:

```sh
DATABASE_URL=postgresql://user@127.0.0.1:5432/cascadegraph ./scripts/run-local.sh --postgres
```

## Online: Render (compute) and Neon (storage)

1. Create a free project at https://neon.com. In **Connect**, turn **Connection
   pooling off** and copy the connection string. The pooled host (`-pooler`)
   rejects the statement timeouts this app sets.
2. Push this code to your GitHub repository.
3. At https://render.com choose **New → Blueprint** and select the repository
   and branch. `render.yaml` creates one free Docker web service.
4. Create an application at https://clerk.com and choose the sign-in methods.
   From **API keys**, copy the publishable key and the secret key.
5. Render asks for three values: the Neon string as `DATABASE_URL`, the
   publishable key as `VITE_CLERK_PUBLISHABLE_KEY` and the secret key as
   `CLERK_SECRET_KEY`. Enter the secret key only there, never in the repository.
   The database schema is created on first start.

The publishable key is built into the frontend, so redeploy after changing it.

### Which Clerk keys

Use a **development** instance (`pk_test_` and `sk_test_`) on a free
`onrender.com` address. A Clerk production instance needs a domain you own and
can add DNS records to; see
https://clerk.com/docs/guides/development/deployment/production. A development
instance is limited to 100 users, shows a development badge, and Clerk does not
consider it suitable for production workloads. If you later add your own domain,
switch to production keys; accounts do not carry over.

Free-tier limits, checked December 2026 (confirm current terms with each
provider):

- Render stops a service after 15 minutes without traffic (see **Staying
  awake** below). A workspace gets 750 instance hours a month and 512 MB of memory per
  free instance. See https://render.com/docs/free.
- Neon offers 1 GB of storage and 100 compute-unit hours per project each month,
  and sleeps after 5 idle minutes.
- Behind Render's proxy, the per-address request limits are shared by all
  visitors. This suits a demo or a small team, not public traffic.
- Large uploads may exceed 512 MB of memory. Upload only the relevant files or
  choose a project folder.

## Staying awake

On Render the app requests its own `/api/healthz` every 10 minutes, using the
`RENDER_EXTERNAL_URL` that Render sets, so the free service does not reach the
15-minute idle limit. The ping does not touch the database, so Neon still
sleeps. Set `CASCADEGRAPH_KEEPALIVE_MINUTES` to `0` to turn it off.

- One always-on service uses up to 744 of the 750 monthly instance hours. A
  second free service in the same workspace would use them up, and Render then
  suspends all free services until the next month.
- The ping cannot wake a service that Render has already stopped. Open the site
  once and it resumes pinging.
- Render's documentation does not say whether a service's requests to itself
  count as traffic. If the site still sleeps, point an external uptime monitor
  at `/api/healthz`.

## Optional extras

- **AI extraction:** each visitor can enter their own OpenAI or OpenRouter key in
  **Settings**. Provider usage may be billed by that provider.
- **Sign-in on your own machine:** local runs have no accounts unless you set
  `VITE_CLERK_PUBLISHABLE_KEY` (used at build time) and `CLERK_SECRET_KEY`.
