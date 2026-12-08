# Admin Accounts and Login

The website ships a zero-dependency auth layer built on Node's own crypto and SQLite. Passwords are **scrypt** hashes (memory-hard, OWASP-recommended class; same family as Django's default) with a per-user random salt, stored server-side only. Login state is a **random opaque session token in SQLite** sent as an HttpOnly cookie — the classic WordPress/Django/Laravel pattern, chosen over JWT because an admin can disable an account and its sessions die instantly.

## Where credentials live

- `auth.sqlite` inside `GALLERY_DATA_DIR` — same directory as `gallery.sqlite`, so the existing whole-directory backup procedure covers accounts too.
- Tables: `users` (login, scrypt hash, role `admin`/`member`, status `active`/`disabled`), `sessions` (SHA-256 of token, expiry, sliding 14-day life), `login_attempts` (rate limiting).
- The Discord bot does not touch this file; the gallery DB is untouched, so the bot is unaffected.
- Password format is `scrypt$N$r$p$salt$hash`, so raising the cost later transparently rehashes everyone on their next successful login.

## Security properties

- Login rate limit: 5 failures per login+IP per 15 minutes **and** a whole-IP
  budget of 30 failures per hour across all usernames (429 + Retry-After), so
  neither guessing one password nor sweeping many usernames can hammer the door.
- Unknown users still pay the hash cost, so timing does not reveal which logins exist.
- Cookies: HttpOnly, SameSite=Lax, path `/`; **additionally `Secure` when `NODE_ENV=production`** — set that on any HTTPS server.
- All state-changing endpoints also require header `x-requested-with: fetch`, a second CSRF barrier beyond SameSite.
- Lockout guards: the last active admin cannot be demoted, disabled, or deleted; nobody can disable or delete their own account.

## First boot

```sh
npm run auth:create-admin          # interactive prompts; refuses if an admin exists
npm run auth:create-user -- login  # member account
npm run auth:reset-password -- login  # recovery; also signs that account out
```

Passwords are prompted, never argv/env, so they never enter shell history, `ps`, or git.

## Deployment notes

- Behind nginx or another proxy set `TRUST_PROXY=1`, otherwise every login attempt shares the proxy's IP and the rate limiter treats the whole club as one attacker.
- Set `NODE_ENV=production` on an HTTPS deployment so cookies carry `Secure`.
- Without `auth.sqlite` present, the public site is unchanged; only `/admin.html` and `/api/auth/*`, `/api/admin/*` are new.

## Signup requests

- On the login page, **Request an account** asks for a name, `@latech.edu` address, an 8-digit Louisiana Tech student ID, username, and a new password for the club website. The site checks the email domain and ID format, but does **not** verify inbox ownership, the ID, or student status. No emails are sent.
- Student IDs are admin-only. Declining clears the ID. Approval retains it under **Signup Requests → Student IDs for school records**, separately from the member account and the Recent decisions list. Once Louisiana Tech confirms the roster update and no longer requires the club copy, an admin can use **Clear student ID** without affecting the account. This clears the live record, not any copies in backups or exports. IDs cleared before this change cannot be recovered through the app.
- Open **Admin → Signup Requests** to review pending requests. Confirm the applicant outside the site before approving, and tell them the decision through your normal club channel. Approval creates an active member account with their chosen username and password; decline creates no account. Recent decisions show the reviewing admin and time.
- Requests and the rate limit live in `auth.sqlite`. One pending request or linked account per normalized email. There are 20 submissions per IP in a rolling hour, counting invalid and duplicate submissions. Passwords are stored only as hashes, and the hash is removed from the request after either decision.
- Public signup strictly requires HTTPS. For Cloudflare Tunnel forwarding to Node over loopback, signup reads `X-Forwarded-Proto` and the validated `CF-Connecting-IP` from that local connection without enabling global proxy trust. Other reverse proxies still need explicit, safe proxy configuration. Verify the public signup page over HTTPS and confirm that plain HTTP redirects before entering credentials.

## Endpoints

| Route | Auth | Purpose |
|---|---|---|
| `POST /api/auth/login` | — | start a session (sets cookie) |
| `POST /api/auth/signup` | — | request a member account over HTTPS |
| `GET /api/admin/signups` | admin | list pending requests, retained roster IDs, and 50 recent decisions over HTTPS |
| `PATCH /api/admin/signups/:id` | admin | approve or decline a request `{decision}` |
| `DELETE /api/admin/signups/:id/student-id` | admin | clear the retained ID without changing the member account |
| `POST /api/auth/logout` | — | end session |
| `GET /api/auth/me` | any active session | current user |
| `GET /api/admin/users` | admin | list accounts |
| `POST /api/admin/users` | admin | create account `{login, password, role}` |
| `POST /api/admin/users/:id/password` | admin | reset password (kills their sessions) |
| `PATCH /api/admin/users/:id` | admin | `{"role": …}` or `{"status": …}` |
| `DELETE /api/admin/users/:id` | admin | delete account and sessions |

The public **Log in** link opens `/login.html`. Signed-in users can use **Account** to sign out. The header shows **Admin** only for an active administrator session; access to the management APIs is checked separately on the server. The panel UI lives at `/admin.html`.
