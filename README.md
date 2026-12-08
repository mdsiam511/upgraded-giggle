# Bangla Hub — Vercel

Vercel-ready Node.js version of the PHP website. Video files and images are stored in Vercel Blob; accounts, videos, settings, reports, and real view counts are stored in PostgreSQL.

## Deploy

1. Create a GitHub repository and upload the contents of this folder (`vercel-app`) to it.
2. Import the repository in Vercel. No framework preset is required; use the project root containing this `package.json`.
3. In Vercel **Storage**, create a PostgreSQL store from the Marketplace (Neon is supported) and connect it to the project. Make sure the project receives `DATABASE_URL`.
4. Create a **public Vercel Blob** store. Enable its read/write token for the project so Vercel supplies `BLOB_READ_WRITE_TOKEN`.
5. In **Project → Settings → Environment Variables**, set:
   - `SESSION_SECRET`: a randomly generated secret with at least 32 characters.
   - `ADMIN_EMAIL`: the first admin email.
   - `ADMIN_PASSWORD`: a unique password with at least 12 characters.
   The database is initialized automatically and the first admin is created from these values. Changing `ADMIN_PASSWORD` later does not reset an existing admin account.
6. Redeploy after connecting storage and adding environment variables.
7. Open the Vercel deployment URL and sign in at **Admin login**.

Never commit `.env` or send environment-variable values in screenshots. Add custom domains in Vercel only after deployment works on the generated `*.vercel.app` URL.

For local frontend preview, run `npm run dev`. Full-stack authentication, storage, and API routes require Vercel with PostgreSQL and Blob connected.

## Features

- Searchable video catalogue and category filters.
- Public direct HTTPS MP4/WebM/OGG links or admin-only direct browser uploads to Vercel Blob.
- Admin sign-in, video add/edit/delete, customer password reset, report moderation, site title, logo/cover uploads, and four ad-code slots.
- Self-service customer registration/login using customer ID or email, with recovery-code password reset.
- Real unique-per-IP video views; raw IP addresses are not stored.
- Database schema is created automatically on first request.

Use only videos and ad code you have permission to publish. Vercel Blob uploads are public so viewers can play them without signing in.
