# Deploying to Vercel (free Hobby plan)

> **The backend no longer runs on Vercel.** It now sends campaigns in the background on its own and pushes progress to the dashboard over WebSockets (Socket.IO). Vercel Functions stop after each request and can't hold WebSocket connections. Run the backend as an always-on Node server instead, for example on Railway, Render, Fly.io or a VPS: `pnpm install`, `pnpm --filter backend build`, then `node dist/main` in `backend/`, with the same environment variables as below. The frontend (Step 7) can stay on Vercel, with `NEXT_PUBLIC_API_URL` pointing at that server. The MongoDB Atlas and Blob store steps still apply. The sections below about sending runs and the function timeout describe the old Vercel setup.

The app runs as two Vercel projects from the same GitHub repository:

| Project | Root Directory | What it is |
| --- | --- | --- |
| Backend | `backend` | NestJS API at `https://<backend>.vercel.app/api` |
| Frontend | `frontend` | Next.js dashboard at `https://<frontend>.vercel.app` |

Data is stored in **MongoDB Atlas** (accounts, contact lists, campaigns) and attachments in **Vercel Blob** (private store). Both are free at this scale.

## How sending avoids timeouts

Vercel's Hobby plan stops any request after **300 seconds (5 minutes)**. This limit is fixed. It cannot be raised to 10 minutes on the free plan. A batch of 50 emails with a 6-second delay takes about 7 minutes, so it cannot run inside one request.

The app sends a campaign in **runs** instead:

1. You click **Send**. The backend saves the campaign in MongoDB.
2. The dashboard calls `POST /api/campaigns/:id/run`. That request sends emails for up to **3 minutes**, saves progress after every email, and returns.
3. The dashboard immediately starts the next run. It repeats until the campaign is finished.

Each run always finishes in under 5 minutes (a 3-minute sending budget, plus at most 90 seconds for one slow email). So there is no timeout, whatever the batch size. If a run fails (network drop, Vercel restart), the dashboard retries. The next run continues from the saved position. Rows already emailed are not sent again, and two runs can never send the same campaign at the same time.

**Keep the dashboard tab open while sending.** If you close it, sending pauses. Open the dashboard again and it continues where it stopped.

## How many emails can I send with a 6-second delay?

Each email takes the delay (6 s on average; the app varies it by ±20%) plus the time the mail server takes to accept the message:

| Email type | Time per email (approx.) | Per 3-minute run | 50 emails take |
| --- | --- | --- | --- |
| Text only | ~8 s | ~22 emails | ~7 min (3 runs) |
| With a small PDF (1–3 MB) | ~10 s | ~18 emails | ~8–9 min |
| With a 10–18 MB video | ~13–18 s | ~10–13 emails | ~11–15 min |

- **Without runs**, one 5-minute request could only fit about 37 text emails, or about 20 with a video. That is why 40–50 in a single request would time out.
- **With runs**, Vercel sets no limit on batch size. 50, 100 or 200 emails all work as long as the tab stays open.
- **The real limits are your mailbox's:** Gmail allows about 500 emails/day (2,000 on Google Workspace), and Zoho depends on your plan. New mailboxes should stay at 30–50 emails per day at first, or messages land in spam.
- **Free-plan usage:** a 50-email batch uses roughly 0.25 GB-hours of the 360 GB-hours of function memory included each month. CPU use is tiny, because the function is mostly waiting.

> Vercel's Hobby plan is meant for personal, non-commercial use ([fair use guidelines](https://vercel.com/docs/limits/fair-use-guidelines#commercial-usage)). If this is for business outreach, Vercel may ask you to upgrade to Pro.

---

## Step-by-step deployment

### Step 1: Push the code to GitHub

1. Commit all changes and push to `https://github.com/Ifham-Ansari/Cold-Outreach`.
2. Check that `backend/.env` is **not** on GitHub (it is in `.gitignore`).

### Step 2: Prepare MongoDB Atlas

You already have a cluster (`MONGODB_URI` in `backend/.env`).

1. Open [cloud.mongodb.com](https://cloud.mongodb.com) → your project → **Network Access** → **Add IP Address** → **Allow access from anywhere** (`0.0.0.0/0`) → **Confirm**. Vercel does not have fixed IP addresses, so this is required.
2. Optional: copy your existing local data (sender accounts, contact lists, campaign history) into MongoDB. From the project root, run:

   ```powershell
   pnpm --filter backend migrate:mongodb
   ```

   Attachments are not copied. Upload them again in the dashboard after deploying.

### Step 3: Create the backend project

1. Open [vercel.com/new](https://vercel.com/new) and import the `Cold-Outreach` repository.
2. **Project Name:** `cold-outreach-api` (or anything you like).
3. **Root Directory:** click **Edit** and choose `backend`.
4. **Framework Preset:** it should show **NestJS**. Leave the build and output settings empty (default).
5. Open **Environment Variables** and add:

   | Name | Value |
   | --- | --- |
   | `MONGODB_URI` | same as in `backend/.env` |
   | `MONGODB_DB` | `cold-outreach` |
   | `AUTH_USERNAME` | `ifham ansari` |
   | `AUTH_PASSWORD` | a long, unique password |
   | `AUTH_SECRET` | a random 64-character value (see below) |
   | `ENCRYPTION_KEY` | **the same value as in `backend/.env`**, so migrated senders still work |
   | `FRONTEND_URL` | `http://localhost:3000` for now; you will change it in step 7 |

   Generate a random secret with:

   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

6. Click **Deploy** and wait until it finishes.
7. Copy the production URL, for example `https://cold-outreach-api.vercel.app`.

### Step 4: Set the function timeout

1. In the backend project, open **Settings** → **Functions**.
2. Make sure **Fluid Compute** is **enabled**. Without it, the Hobby limit drops to 60 seconds.
3. Set **Function Max Duration** to **300** seconds (the Hobby maximum) and click **Save**.

### Step 5: Create the Blob store for attachments

1. In the backend project, open **Storage** → **Create Database** → **Blob** → **Continue**.
2. Set access to **Private**. This matters: the app uploads and reads attachments as private files.
3. Name it `cold-outreach-attachments` and create it.
4. Connect it to the **backend** project, with **Production**, **Preview** and **Development** ticked. This adds `BLOB_READ_WRITE_TOKEN` to the backend project.
5. Redeploy so the new variable is used: **Deployments** → the latest deployment → **⋯** → **Redeploy**.
6. For local development, copy `BLOB_READ_WRITE_TOKEN` from the store's **.env.local** tab into `backend/.env`.

### Step 6: Check the backend

Open `https://<backend>.vercel.app/api/health` in the browser. You should see:

```json
{ "ok": true, "missingEnv": [], "database": "connected" }
```

- If `missingEnv` lists names, add those variables and redeploy.
- `"database": "unreachable"` means `MONGODB_URI` is wrong or step 2.1 (Network Access) was skipped.

### Step 7: Create the frontend project

1. Open [vercel.com/new](https://vercel.com/new) again and import the **same** repository.
2. **Project Name:** `cold-outreach` (or anything you like).
3. **Root Directory:** `frontend`. The Framework Preset should show **Next.js**.
4. **Environment Variables:**

   | Name | Value |
   | --- | --- |
   | `NEXT_PUBLIC_API_URL` | `https://<backend>.vercel.app/api` (must end with `/api`) |

5. Click **Deploy**, then copy the production URL, for example `https://cold-outreach.vercel.app`.

### Step 8: Allow the frontend to call the backend

1. In the **backend** project, go to **Settings** → **Environment Variables**.
2. Edit `FRONTEND_URL` and set it to the frontend URL, for example `https://cold-outreach.vercel.app`. To keep local development working too, use `https://cold-outreach.vercel.app,http://localhost:3000`.
3. Redeploy the backend (**Deployments** → **⋯** → **Redeploy**).

### Step 9: Test it

1. Open the frontend URL and sign in.
2. **Sender account:** if you didn't migrate, add your Gmail/Zoho sender again. Click **Verify** if it's already there.
3. Upload the `.xlsx` or `.csv` contact list (under 4 MB).
4. Choose **Document** or **Video** and upload the attachment (up to 18 MB).
5. Click **Send test** to yourself and check the email and attachment.
6. Send a small real batch first (for example 5 rows), then your 40–50 rows. Keep the tab open until the status is **Completed**.

### Follow-ups

Follow-ups need no cron job or background worker. Each lead stores when every step was sent and when its next follow-up becomes ready (UTC timestamps in MongoDB). The server compares them with its own clock whenever a page loads, so restarts and closed tabs don't affect the timing. When a follow-up is ready, the sender's page shows a banner, and you send it the same way as the initial email.

Optional: to change the waits between steps, add `FOLLOWUP_DELAY_DAYS` (for example `2,3,5,7,14`) to the backend project and redeploy.

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Build fails during `pnpm install` with a pnpm version or lockfile error | In both projects, add the environment variable `ENABLE_EXPERIMENTAL_COREPACK` = `1` and redeploy. Vercel then uses pnpm 11.20.0 from `package.json`. |
| Browser console shows a CORS error | `FRONTEND_URL` on the backend must match the frontend URL exactly. Redeploy the backend after changing it. |
| "Cannot reach the backend" | `NEXT_PUBLIC_API_URL` must be `https://<backend>.vercel.app/api`. It is built into the frontend, so **redeploy the frontend** after changing it. |
| "Upload failed" for attachments | The Blob store must be **Private** and connected to the backend project, and the backend must be redeployed after connecting it. |
| A saved sender fails with "Unsupported state or unable to authenticate data" | `ENCRYPTION_KEY` differs from the one used to save it. Delete the sender and add it again. |
| Gmail rejects the login from Vercel | Use a 16-character **App Password**. Also check [myaccount.google.com/notifications](https://myaccount.google.com/notifications) for a "blocked sign-in attempt" and approve it. |
| Campaign shows "Sending" but nothing happens | The tab that runs it was closed. Open the dashboard; it resumes automatically. |
| Requests to the backend return a Vercel login page | Backend project → **Settings** → **Deployment Protection** → turn off **Vercel Authentication** for production. The API has its own login. |
