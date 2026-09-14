# Vercel deployment

The frontend can be deployed to Vercel as its own project with `frontend` selected as the Root Directory.

Do not deploy the current backend to Vercel yet. It stores accounts, contact lists, attachments, encryption keys, and campaigns in the local `backend/data` directory. Vercel Functions use an ephemeral, read-only deployment filesystem, so data can disappear between invocations. The background campaign loop can also stop as soon as the request that started it completes.

## Required production architecture

To host both applications on Vercel reliably, configure MongoDB Atlas for persistence, then replace the in-process campaign runner with:

- MongoDB Atlas for accounts, contact rows, campaign state, logs, and attachment metadata.
- Vercel Blob direct uploads for attachments. Vercel Function request bodies are limited to 4.5 MB; the app currently accepts attachments up to 18 MB.
- Vercel Workflows or a durable background-job service for one-email-at-a-time sends and delays. The job must persist its next row before each send and resume independently of the initiating HTTP request.

This is necessary even with a 10-minute function setting. The current start request returns before the email loop completes, so its process is not guaranteed to remain available afterwards.

## Environment variables

Set these in the backend Vercel project's Production environment. Do not commit real values.

```text
AUTH_USERNAME=ifham ansari
AUTH_PASSWORD=<your-long-unique-password>
AUTH_SECRET=<64-character-random-secret>
ENCRYPTION_KEY=<64-character-random-secret>
FRONTEND_URL=https://<your-frontend-domain>
MONGODB_URI=<mongodb-atlas-connection-string>
MONGODB_DB=cold-outreach
BLOB_READ_WRITE_TOKEN=<vercel-blob-token>
```

Set this in the frontend Vercel project:

```text
NEXT_PUBLIC_API_URL=https://<your-backend-domain>/api
```

`AUTH_SECRET` and `ENCRYPTION_KEY` can each be generated locally with:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Vercel Hobby limits

Vercel Hobby has a hard 300-second (5-minute) function limit. It cannot be configured for 10 minutes.

At a 6-second delay, 50 emails have 49 pauses and therefore take at least 294 seconds before SMTP delivery time. SMTP delivery and the app's delay variation can push that well beyond the Hobby limit. After moving the sender to a durable worker, use at most 30 emails per campaign at a 6-second delay. That gives a budget of 174 seconds for pauses and about two minutes for SMTP delivery.

No fixed batch size can guarantee a short run when an SMTP provider is slow. A durable worker is what prevents an interrupted campaign from becoming a timeout or losing its progress.

## Free-plan deployment steps

1. Push this repository to GitHub without committing `backend/.env`.
2. In Vercel, create a project from the repository and select `frontend` as its Root Directory.
3. Use the default Next.js build settings and deploy the frontend project.
4. Do not set `NEXT_PUBLIC_API_URL` until a durable backend exists; it must point to that backend's `/api` URL.
5. Before deploying a backend, migrate local JSON data to PostgreSQL, move attachments to Vercel Blob direct uploads, and move campaign processing to Vercel Workflows or another durable worker.
6. Create a second Vercel project with `backend` as its Root Directory after that migration, then set the backend environment variables listed above and redeploy.
7. Copy the backend project's production URL into the frontend project's `NEXT_PUBLIC_API_URL`, then redeploy the frontend.

The unmodified backend must not be deployed to the free Vercel plan: it would lose uploaded data and can interrupt sends even below five minutes.