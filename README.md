# Latch

Every webhook lands.

Latch sits between webhook providers (Paystack, Flutterwave, Stripe and
others) and your server. It accepts each webhook, stores it durably before
acknowledging it, then delivers it to your server with retries and replay.
The delivery history can be inspected through an API and a local MCP server.

**Status: early development.** Nothing here is production ready, and there is
no hosted service. The design decisions are recorded in
[docs/decisions.md](docs/decisions.md).

## Requirements

- Node.js 22
- Docker (for Postgres and Redis)

## Quickstart

```sh
git clone https://github.com/TG199/latch.git
cd latch
npm install
cp .env.example .env        # then set a real password in both places
docker compose up -d        # Postgres and Redis
npm run migrate
npm run dev
```

Check that it is running:

```sh
curl localhost:5000/health/live
curl localhost:5000/health/ready
```

`/health/ready` returns 503 when Postgres is unreachable.

## Scripts

Script names below are assumed; match them to `package.json`.

| Script                 | Purpose                            |
| ---------------------- | ---------------------------------- |
| `npm run dev`          | Start the API with reload          |
| `npm run build`        | Compile to `dist/`                 |
| `npm run migrate`      | Apply SQL files from `migrations/` |
| `npm test`             | Run the Jest tests                 |
| `npm run lint`         | Run oxlint                         |
| `npm run format:check` | Check formatting with Prettier     |
| `npm run typecheck`    | Type-check without emitting        |

## Layout

```
src/config       environment parsing and validation
src/db           connection pool, migration runner, health probe
src/http         error types and the error handler
src/controllers  request handlers
src/routes       route definitions
migrations       numbered SQL migrations
docs             decision log
site             landing page (deployed separately)
```

## License

MIT
