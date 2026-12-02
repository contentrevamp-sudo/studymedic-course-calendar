# StudyMEDIC Course Calendar & Mentor Scheduler

A static web app (no build step) for creating course batches, scheduling live sessions,
assigning mentors by course/stream, and blocking mentor double-bookings.

- **Hosting:** Vercel (static files: `index.html`, `app.js`)
- **Database:** Supabase project `studymedic-course-calendar` (Mumbai, `ap-south-1`)

## How login works
Passwords are bcrypt-hashed and checked inside the database by `app_login()`.
It returns a session token (valid 12 hours). The page sends the token as the `x-app-token` header,
and Row Level Security lets only requests with a valid token read or change data.
The `app_users` table cannot be read from the browser at all.

The Supabase **publishable key** in `app.js` is meant to be public. Never put the
`service_role` / secret key in this repo.

## Roles
- **SuperAdmin:** manage users (create, deactivate, reset password), add mentors, delete batches/sessions
- **TeamLead / Coordinator:** create batches and sessions. Coordinators with assigned courses see only their courses.

## Database
The full schema is in `supabase/migrations/001_init.sql`.

## Local preview
Open `index.html` through any static server, for example `npx serve .`
