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
4. Paste the Neon string when asked for `DATABASE_URL`. The schema is created on
   first start.

Free-tier limits, checked December 2026 (confirm current terms with each
provider):

- Render stops an idle service after 15 minutes; the next visit takes about a
  minute. A workspace gets 750 instance hours a month and 512 MB of memory per
  free instance. See https://render.com/docs/free.
- Neon offers 1 GB of storage and 100 compute-unit hours per project each month,
  and sleeps after 5 idle minutes.
- Behind Render's proxy, the per-address request limits are shared by all
  visitors. This suits a demo or a small team, not public traffic.
- Large uploads may exceed 512 MB of memory. Upload only the relevant files or
  choose a project folder.

## Optional extras

- **AI extraction:** each visitor can enter their own OpenAI or OpenRouter key in
  **Settings**. Provider usage may be billed by that provider.
- **Sign-in:** create a Clerk application and set `VITE_CLERK_PUBLISHABLE_KEY`
  (used at build time) and `CLERK_SECRET_KEY`. Without both, visitors are guests.
