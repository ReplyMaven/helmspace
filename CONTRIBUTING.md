# Contributing to Helmspace

Thanks for helping. Bug reports, fixes and small improvements are welcome as issues and pull requests. For anything
larger (a new feature, a new runtime, a change to the MCP tools), open an issue first so we can agree on the shape
before you spend time on it.

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Set up

You need Node.js 22 or later and pnpm 10.

```bash
pnpm install
cp deploy/cloudflare/.dev.vars.example deploy/cloudflare/.dev.vars
pnpm --filter @helmspace/cloudflare migrate:local
pnpm build
pnpm dev            # the Worker on http://localhost:8787
pnpm dev:web        # optional: the web app with hot reload on http://localhost:5173
```

Or run the Node server, the one in the Docker image, on http://localhost:8080. Copy `deploy/node/.env.example` to
`deploy/node/.env` and set `PUBLIC_URL=http://localhost:8080`, `SIGNING_SECRET` (`openssl rand -hex 32`),
`SETUP_CODE` and `DATA_DIR=./data`. Keep the `http://` address: with the example's `https` one, the server will not
start until `EMAIL_DRIVER` is set. Then:

```bash
pnpm build                          # the web app, which the Node server serves from apps/web/dist
pnpm --filter @helmspace/node dev
```

Sign-in codes print in the server log while `EMAIL_DRIVER=console`.

## Before you open a pull request

```bash
pnpm typecheck
pnpm test
```

Both run in CI on every pull request. Add tests for what you change: `deploy/cloudflare/test` covers the app end to
end inside the Workers runtime, and `deploy/node/test` covers the Node server and its adapters.

## How the code fits together

- `packages/core` holds every rule: permissions, tasks, OAuth, email, schedules. It talks to the outside world only
  through the ports in `packages/core/src/ports.ts` (database, files, email, realtime).
- `packages/adapters-*` implement those ports for a runtime, and `deploy/*` wire a runtime together.
- Database writes go through `Db.batch` and are all or nothing. There are no interactive transactions, so code behaves
  the same on D1 and on SQLite.
- The schema is one file, `packages/db/migrations/sqlite/0001_init.sql`. Change it there rather than adding a
  migration file.

## Style

- TypeScript, strict. Match the code around you: small functions, plain names, early returns.
- Comments explain why, in full sentences, for the reader who comes next.
- User-facing text is plain and specific: say what happened and what to do next.

## License

Helmspace is licensed under the GNU Affero General Public License v3.0 only. By contributing, you agree that your
contribution is licensed under the same terms.
