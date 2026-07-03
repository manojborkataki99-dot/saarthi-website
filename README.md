# Saarthi Partner Registration Backend

A small Node.js/Express API that receives partner registrations from the
Saarthi marketplace page — service providers, drivers, hotel/homestay
hosts, and real estate or land owners — and stores them (with uploaded ID
proof and property photos) for your team to review and verify.

## What it does

- `POST /api/register` — public endpoint the website's registration form
  submits to. Validates required fields per partner type, saves uploaded
  files, stores the application in SQLite, and returns a reference ID.
- `GET /api/registrations` — admin: list/filter all applications.
- `GET /api/registrations/:refId` — admin: view one application.
- `PATCH /api/registrations/:refId/status` — admin: mark an application
  `verified` or `rejected`.
- `GET /admin.html` — a minimal browser dashboard to review and act on
  applications (enter your admin key to load the list).

Data is stored in `data/saarthi.db` (SQLite) and uploaded files in
`uploads/`. Both are created automatically on first run.

## Setup

```bash
cd saarthi-backend
npm install
cp .env.example .env
# open .env and set ADMIN_KEY to a long random string,
# and ALLOWED_ORIGINS to the domain(s) that will host the website
npm start
```

The server listens on `http://localhost:4000` by default (change `PORT`
in `.env`).

## Connecting the website

In `saarthi-marketplace.html`, find this line near the top of the
registration script:

```js
const REGISTRATION_ENDPOINT = "/api/register";
```

- If you serve the HTML file **from this same backend** (e.g. by copying
  it into `saarthi-backend/public/index.html`), the relative path works
  as-is.
- If the website is hosted elsewhere (Netlify, Vercel, your own server,
  etc.), change this to the full URL of your deployed backend, e.g.
  `https://api.yourdomain.com/api/register`, and make sure that origin is
  listed in `ALLOWED_ORIGINS` in `.env`.

If the endpoint can't be reached (for example while just previewing the
HTML file locally with no backend running), the form still works: it
saves the submission in the browser's local storage and shows the same
success screen with a reference ID, so the flow can be demoed end-to-end.
Once you connect a real backend, submissions sync to the server instead.

## Reviewing applications

Open `http://localhost:4000/admin.html`, enter the `ADMIN_KEY` from your
`.env` file, and load applications. You can filter by partner type or
status, open uploaded ID proof/photos, and mark applications verified or
rejected.

All admin endpoints require the header `x-admin-key: <your key>` — never
expose this key in the public website's code.

## Production notes

- Put this behind HTTPS (e.g. via a reverse proxy like Nginx, or a host
  that terminates TLS for you).
- Move `ADMIN_KEY` to a proper secrets manager rather than a plain `.env`
  file once you have real users.
- Consider moving uploaded files to object storage (S3-compatible) once
  volume grows — the current setup stores them on local disk, which is
  fine for getting started but doesn't scale across multiple servers.
- Add SMS/WhatsApp/email notifications on submission and on status change
  (Twilio, MSG91, etc. are common choices for Indian phone numbers).
- Add a proper authentication system (e.g. staff login) for the admin
  dashboard instead of a single shared key, once more than one person is
  reviewing applications.
