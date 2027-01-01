# 🏟️ SportLK Backend

<p align="center">
  <strong>The API and data layer for a connected Sri Lankan sports community.</strong>
</p>

SportLK brings players, teams, event organizers, and spectators together to discover sports events and manage tournaments. This repository provides the NestJS API used by the mobile app and admin website.

## 🧰 Technology

| Layer | Technology |
| --- | --- |
| API | NestJS · TypeScript · REST · WebSockets |
| Database | TiDB Cloud or MySQL 8 · TypeORM |
| Mobile client | [Expo / React Native](https://github.com/SportLK/mobile-frontend) |
| Admin website | [Next.js](https://github.com/SportLK/web-admin-frontend) |

## ✨ Capabilities

- User registration, authentication, profiles, and role-based access
- Team and roster management, venues, matches, and statistics
- Community posts, notifications, reports, and moderation workflows
- Live match updates over WebSockets

## 🚀 Run locally

### Requirements

- Node.js 22 or 24 and npm
- A MySQL 8 or TiDB database for development. Do not develop against the production database.

```bash
npm ci
cp .env.example .env      # then fill in the database and the two JWT secrets
npm run db:init:tidb      # creates missing tables, columns and indexes; never drops anything
npm run admin:create      # asks for the first admin's email, name and password
npm run start:dev
```

The API listens at [http://localhost:3000/api/v1](http://localhost:3000/api/v1). Every setting is described in [.env.example](.env.example).

### Available scripts

| Command | Purpose |
| --- | --- |
| `npm run start:dev` | Start the development server with reload |
| `npm run build` | Build the production app |
| `npm run start:prod` | Run the production build |
| `npm run typecheck` | Check types |
| `npm test` | Run all tests (see below) |
| `npm run db:check` | Test the database connection |
| `npm run admin:create` | Create an admin account (asks for the details) |
| `npm run admin:password` | Give an admin a new password and end their session |
| `npm run db:init:tidb` | Add missing tables, columns and indexes |

`db:clean-seed` deletes almost everything in a database. It refuses to run in production and needs `-- --confirm-delete=<database name>`.

### Tests

The integration tests use a real, disposable TiDB in Docker on `127.0.0.1:14000`. They never read `.env`.

```bash
npm run test:db:up
npm test
npm run test:db:down
```

## 🔑 Accounts

### Admins

Nobody can register as an admin. Create one from a computer whose `.env` points at the right database:

```bash
npm run admin:create
```

The command names the database it is connected to, then asks for the email, name and password. The password needs at least 12 characters, is not shown while typing and is stored only as a bcrypt hash. It refuses an email that is already in use. Once an admin exists, it also asks an existing admin to sign in before adding another. `npm run admin:password` replaces a forgotten or leaked password.

`ADMIN_EMAIL` and `ADMIN_PASSWORD` are no longer read. Remove them from `.env` and from the server's settings.

### Password reset

The app requests a reset link and the admin site's `/reset-password` page accepts it. Links expire after 30 minutes and work once; using one ends the open session. The email goes out through Brevo (`BREVO_API_KEY`) or Amazon SES (`EMAIL_PROVIDER=ses`), from a verified `EMAIL_FROM` address. Set `PASSWORD_RESET_URL` to the reset page. For testing on a phone, use the computer's LAN address instead of `localhost`.

The answer is the same whether or not an account exists, so delivery problems appear only in the server log.

## 🗄️ Database changes

The schema is never synchronized automatically on TiDB Cloud or when `NODE_ENV=production`. Run `npm run db:init:tidb` against a development database first, take a backup, then run it against production. Run it before starting a new version of the API: for example, tournaments need the `start_time` column and fail without it.

Team logos and tournament banners are stored inside their row as data URLs, so the API refuses any over 65,000 characters. The app shrinks pictures to fit.

### Who can do what

Teams and tournaments are listed as soon as they are created; nobody approves them.

| | Team manager | Organizer | Admin |
| --- | --- | --- | --- |
| Teams | Create, and edit their own | View | View, suspend, delete |
| Tournaments | Register teams | Create, and edit or delete their own | View, suspend, delete |

A team that has results or is in a running tournament cannot be deleted, only suspended. Becoming a team manager or organizer still needs an approved application.

### Time zones

`DATETIME` columns hold no time zone. With `DB_TIMEZONE` empty, the API reads and writes them in the time zone of the computer it runs on, while timestamps filled in by the database are UTC. On a server set to UTC, which is what most hosts use, the two agree. On a computer set to Sri Lanka time, new posts and notifications look 5½ hours old.

`DB_TIMEZONE=Z` makes the API always use UTC. Use it for every new database. Before setting it on a database that already has data, check whether match times were saved from a computer that was not on UTC: those rows would shift and need converting first.

## ☁️ Deploy to Vercel

Vercel detects `src/main.ts` and runs the whole API as one function. `vercel.json` places it in Tokyo (`hnd1`), next to the TiDB Cloud cluster; change `regions` if the database moves.

| Variable | Value |
| --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | From TiDB Cloud → Connect |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Two different random values of 32 characters or more |
| `CORS_ORIGIN` | The admin site's address, for example `https://<admin>.vercel.app` |
| `DB_TIMEZONE` | `Z` |
| `PASSWORD_RESET_URL` | `https://<admin>/reset-password` |
| `EMAIL_FROM`, `BREVO_API_KEY` | Only when password reset emails are used |

`NODE_ENV`, TLS, `TRUST_PROXY` and a small connection pool are set automatically there. Do not set `PORT`. With Vercel's standard protection the production address is public; preview addresses ask for a Vercel login, so point the apps at production.

Deploy with `npx vercel deploy --prod`, then check `/health` (the process) and `/api/v1/health/ready` (the database).

What is different from a server that always runs:

- An open WebSocket keeps the function running and uses the free plan's memory allowance, and it is closed after 5 minutes. Both apps reconnect, and close theirs when it is not needed.
- Vercel may run several instances. A live update reaches the clients of one instance; the others catch up within 20–30 seconds. The login limit is counted per instance.
- The first request after a quiet period takes longer.

## 🖥️ Deploy to a server

1. Install with `npm ci`, build with `npm run build`, start with `npm run start:prod`.
2. Set `NODE_ENV=production`, the `DB_*` values, both JWT secrets, `CORS_ORIGIN` (the admin site's address) and `TRUST_PROXY`. The API refuses to start in production without its secrets.
3. Use `/api/v1/health/ready` as the health check. It answers 503 while the database cannot be reached. `/api/v1/health` only reports that the process is running.
4. Run one instance. The login limit and WebSocket rooms are kept in memory; more instances need a shared Redis adapter.

## 🔗 SportLK repositories

- [Backend API](https://github.com/SportLK/backend)
- [Mobile app](https://github.com/SportLK/mobile-frontend)
- [Admin website](https://github.com/SportLK/web-admin-frontend)
