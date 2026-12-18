# Cold Outreach

Send personalized cold emails from your own Gmail or company (Zoho) mailbox, with a video or document attached, to a chosen range of rows from an `.xlsx` or `.csv` lead list.

- `backend/` is the NestJS API on port 4000. It handles SMTP sending, XLSX and CSV parsing and the sending queue.
- `frontend/` is the Next.js dashboard on port 3000.

## Run it

Copy `backend/.env.example` to `backend/.env` and fill it in. You need a MongoDB Atlas connection string and a Vercel Blob token; see [VERCEL_DEPLOYMENT.md](VERCEL_DEPLOYMENT.md).

This is a pnpm workspace. Run these from the project root:

```bash
pnpm install
pnpm dev          # starts backend (port 4000) and frontend (port 3000) together
```

Then open http://localhost:3000.

To start only one app, use `pnpm dev:backend` or `pnpm dev:frontend`. `pnpm build` builds both apps.

## How to use it

1. **Sender account.** Add the mailbox to send from.
   - **Gmail**: use an **App Password**, not your normal password. Turn on 2-Step Verification, then create one at https://myaccount.google.com/apppasswords.
   - **Company email (Zoho)**: `ifham@brandwings.online` is hosted by Zoho. Use your Zoho Mail password, or an app-specific password if two-factor login is on. The app tries `smtppro.zoho.com` first, then `smtp.zoho.com`, and saves whichever works.
   - Credentials are checked against the mail server before they are saved. Passwords are stored encrypted (with `ENCRYPTION_KEY`) in MongoDB.
2. **Contacts.** Upload an `.xlsx` or UTF-8 `.csv` file with an **Email** header. The [lead template](frontend/public/lead-template.csv) includes all 15 agency fields. **Agency_Name** supplies the business name and **City** supplies the location. Similar names such as Company, City, Address and E-mail are also recognized. Right after the upload you choose which sender the whole file is assigned to (you can change it later). Rows show 100 per page. Choose rows by typing *From*/*To*, by clicking a start row and then an end row, or with *Next 100 rows*.
3. **Email.** Click the subject or body and select a placeholder. To use each row’s prewritten email, set the subject to `{{subject}}` and the body to `{{email_body}}`. For a custom message, try `Hi {{first_name_used|there}},` followed by `{{personalized_hook}}` and `{{live_demo_link}}`. Quote CSV fields containing commas or line breaks and double any quotes inside them. `{{outreach_status}}` reads the imported value and does not set campaign state. You can use `{{business_name}}`, `{{location}}`, `{{email}}` and any other column, such as `{{phone}}`. A fallback like `{{business_name|there}}` is used when a cell is empty. Choose **Document** or **Video**, upload the file once, and reuse it for every batch. Use **Send test** to check the email before a real send.
4. **Review & send.** Emails go out one at a time with a pause between them (varied ±20%). You can watch progress live and cancel at any time. The backend sends by itself, so you can close the dashboard; progress is pushed to every open dashboard over a WebSocket (Socket.IO). Each sender sends on its own, so several senders send at the same time. If the backend restarts, sending carries on where it left off.

### Outreach emails and follow-ups

**Outreach Emails** (or **Open** on a sender account) opens a page for each sender:

- **Outreach** shows the initial email and five follow-ups, each with its own subject, body and attachment, plus a summary of where the campaign stands.
- **Assigned leads** lists the lead files assigned to that sender. Open a file to see every lead's status and send date for each step.

Each lead's timeline starts when its initial email is actually sent, whether from this page or from **Campaigns**. The follow-ups become ready after these waits:

| Step | Ready after |
| --- | --- |
| Follow-up 1 | 2 days after the initial email |
| Follow-up 2 | 3 days after follow-up 1 |
| Follow-up 3 | 5 days after follow-up 2 |
| Follow-up 4 | 7 days after follow-up 3 |
| Follow-up 5 | 14 days after follow-up 4 |

Each wait counts from when the previous email was actually sent to that lead, so leads can be at different stages. Follow-ups are **never sent automatically**. When one is due, the sender's page (and **Notifications**) shows a banner such as "Follow-up 1 is ready to send for 247 leads." Click **Review & Send**, choose the leads, and confirm. The emails then go out one at a time, with the same pause between them as any other campaign.

To change the waits, set `FOLLOWUP_DELAY_DAYS` in `backend/.env` (for example `2,3,5,7,14`). The ready time is saved on each lead when its previous email is sent, so a change only affects emails sent after it. In **Assigned leads**, mark a lead **Replied** or **Unsubscribed** to stop its follow-ups.

### Bulk Send Control Center

**Bulk Send** lists every sender with its assigned leads, status, start time, delay, row range and **Last Sent Row**. Click **Configure & Send** on a sender to choose:

- one of its assigned lead files (other senders' files are never offered);
- the email type (initial email or follow-up 1–5);
- the start and end rows;
- the delay between emails;
- whether to start now or at a set time.

The page shows how many leads in the range will get the email and why the others are skipped (already sent, not due yet, and so on). It uses the email saved for that sender and step on its own page; if that email changes before a scheduled start, the version saved at the start time is used.

- **Last Sent Row** is saved per lead file and email type. It only moves past rows that are done: sent, or never sendable (invalid, duplicate, replied, unsubscribed). A failed row stops it, so starting from **Last Sent Row + 1** retries that lead. Leads that already got the email are skipped, never sent twice.
- **Pause** stops before the next email, and **Resume** carries on from the next row. **Stop** ends the send, and **Unschedule** cancels a scheduled one.
- A bulk send is a normal campaign underneath. Leads get the same step records, timestamps and follow-up timers as sends from a sender's page, and it shows up in **History**.
- If the sender is already sending another campaign when a bulk send is due, it shows **Waiting** and starts when that campaign finishes.
- Sending doesn't need the app open. A scheduled send starts at its time by itself.

### Built-in safety

- Rows are marked *Sent* or *Failed*. The next batch skips businesses that were already emailed, including those already emailed by the same sender from another of its lead files.
- Each step of the sequence goes to a lead at most once. The server checks the step's record on the lead and marks it in the same database write, just before sending, so a second campaign, a refresh or a retry can't send it again. If sending was cut off mid-email, that email is marked failed with "delivery unknown" and is not retried automatically.
- Failed emails are not marked as sent and stay available to retry.
- Invalid emails, duplicate emails in the same range and unsubscribed leads are skipped.
- Sending stops automatically on errors that would hit every email: rejected login, daily quota reached, account blocked, or 5 failures in a row.
- Each sender can run only one campaign at a time.
- Attachments are limited to 18 MB. Gmail and Zoho cap a message at about 25 MB, and encoding adds a third, so an 11 MB video becomes a message of about 15.8 MB.

### Sending limits

- Gmail allows about 500 emails per day, or 2,000 on Google Workspace.
- Zoho limits depend on your plan.
- New mailboxes that suddenly send hundreds of emails with large attachments usually land in spam. Start with 30–50 per day and increase slowly.

## Tests

```bash
pnpm test                           # unit tests
pnpm --filter backend test:e2e      # full outreach flow over HTTP, with an in-memory MongoDB and a fake mail server
```

The e2e test downloads a MongoDB binary (about 800 MB) the first time it runs. It never uses `backend/.env`, so it doesn't touch your database or send real email.

## Authentication and deployment

The dashboard and every API endpoint require a login. Set `AUTH_PASSWORD`, `AUTH_SECRET`, and `ENCRYPTION_KEY` in `backend/.env` before starting the app. The login username is `ifham ansari`.

The backend must run as an always-on Node server (for example Railway, Render, Fly.io or a VPS: `pnpm --filter backend build`, then `node dist/main` in `backend/`), because it sends campaigns in the background and keeps WebSocket connections open. Vercel Functions can do neither. The frontend can stay on Vercel; point `NEXT_PUBLIC_API_URL` at the backend. [VERCEL_DEPLOYMENT.md](VERCEL_DEPLOYMENT.md) covers MongoDB Atlas, the Blob store and the frontend project. `GET /api/health` reports missing environment variables and whether the database is reachable.
