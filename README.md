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

- Node.js 20 or later and npm
- A MySQL 8 or TiDB database for development. Do not develop against the production database.

```bash
npm ci
cp .env.example .env      # then fill in the database and the two JWT secrets
npm run db:init:tidb      # creates missing tables, columns and indexes; never drops anything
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
| `npm run db:set-admin-password` | Give the existing admin (`ADMIN_EMAIL`) the password in `ADMIN_PASSWORD` |
| `npm run db:init:tidb` | Add missing tables, columns and indexes |

`db:clean-seed` deletes almost everything in a database. It refuses to run in production and needs `-- --confirm-delete=<database name>`.

### Tests

The integration tests use a real, disposable TiDB in Docker on `127.0.0.1:14000`. They never read `.env`.

```bash
npm run test:db:up
npm test
npm run test:db:down
```

## 🗄️ Database changes

The schema is never synchronized automatically on TiDB Cloud or when `NODE_ENV=production`. Run `npm run db:init:tidb` against a development database first, take a backup, then run it against production.

### Time zones

`DATETIME` columns hold no time zone. With `DB_TIMEZONE` empty, the API reads and writes them in the time zone of the computer it runs on, while timestamps filled in by the database are UTC. On a server set to UTC, which is what most hosts use, the two agree. On a computer set to Sri Lanka time, new posts and notifications look 5½ hours old.

`DB_TIMEZONE=Z` makes the API always use UTC. Use it for every new database. Before setting it on a database that already has data, check whether match times were saved from a computer that was not on UTC: those rows would shift and need converting first.

## ☁️ Deployment

The API keeps WebSocket connections open, so host it on a service that runs a long-lived Node process (Render, Railway, Fly or a server), not on Vercel functions.

1. Install with `npm ci`, build with `npm run build`, start with `npm run start:prod`.
2. Set `NODE_ENV=production`, the `DB_*` values, both JWT secrets, `CORS_ORIGIN` (the admin site's address) and `TRUST_PROXY`. The API refuses to start in production without its secrets.
3. Use `/api/v1/health/ready` as the health check. It answers 503 while the database cannot be reached. `/api/v1/health` only reports that the process is running.
4. Run one instance. The login limit and WebSocket rooms are kept in memory; more instances need a shared Redis adapter.

## 🔗 SportLK repositories

- [Backend API](https://github.com/SportLK/backend)
- [Mobile app](https://github.com/SportLK/mobile-frontend)
- [Admin website](https://github.com/SportLK/web-admin-frontend)
