# Cold Outreach

Send personalized cold emails from your own Gmail or company (Zoho) mailbox, with a video or document attached, to a chosen range of rows from an `.xlsx` lead list.

- `backend/` is the NestJS API on port 4000. It handles SMTP sending, xlsx parsing and the sending queue.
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
2. **Contacts.** Upload an `.xlsx` file whose header row has **Business Name**, **Location** and **Email**. Similar names such as Company, City, Address and E-mail are also recognized. Rows show 100 per page. Choose rows by typing *From*/*To*, by clicking a start row and then an end row, or with *Next 100 rows*.
3. **Email.** Write the subject and body. You can use `{{business_name}}`, `{{location}}` and `{{email}}`. A fallback like `{{business_name|there}}` is used when a cell is empty. Choose **Document** or **Video**, upload the file once, and reuse it for every batch. Use **Send test** to check the email before a real send.
4. **Review & send.** Emails go out one at a time with a pause between them (varied ±20%). You can watch progress live and cancel at any time. Keep the dashboard open while it sends: it starts each ~3-minute sending run, so no request hits Vercel's 5-minute limit. If you close it, sending pauses and resumes when you open the dashboard again.

### Built-in safety

- Rows are marked *Sent* or *Failed*. The next batch skips businesses that were already emailed.
- Invalid emails and duplicate emails in the same range are skipped.
- Sending stops automatically on errors that would hit every email: rejected login, daily quota reached, account blocked, or 5 failures in a row.
- Each sender can run only one campaign at a time.
- Attachments are limited to 18 MB. Gmail and Zoho cap a message at about 25 MB, and encoding adds a third, so an 11 MB video becomes a message of about 15.8 MB.

### Sending limits

- Gmail allows about 500 emails per day, or 2,000 on Google Workspace.
- Zoho limits depend on your plan.
- New mailboxes that suddenly send hundreds of emails with large attachments usually land in spam. Start with 30–50 per day and increase slowly.

## Tests

```bash
pnpm test
```

## Authentication and deployment

The dashboard and every API endpoint require a login. Set `AUTH_PASSWORD`, `AUTH_SECRET`, and `ENCRYPTION_KEY` in `backend/.env` before starting the app. The login username is `ifham ansari`.

[VERCEL_DEPLOYMENT.md](VERCEL_DEPLOYMENT.md) has the step-by-step guide for deploying both apps to Vercel's free plan, and how many emails you can send per batch. `GET /api/health` reports missing environment variables and whether the database is reachable.
