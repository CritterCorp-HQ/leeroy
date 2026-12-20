<img src="apps/web/public/logo.png" alt="" width="128" align="right">

# Leeroy

Self-hosted task management that does exactly what it should, and nothing more. Leeroy keeps
**work items** — things that need doing — in **areas** (Homelab, House, …), their **sub-areas**
(Backup, Monitoring, …) and **projects** that cut across areas toward one goal. Work item types
(task, issue, epic, …) bring their own statuses, weight scales and fields, and each area chooses
the types it uses.

It exists because none of the usual tools fit: Redmine and Jira need too much configuration, Plane
needs too many resources for features nobody here uses, Vikunja can do too little, and Todoist
insists on one methodology. Leeroy is one container plus PostgreSQL, works without configuring it
first, and adapts where the process needs it.

Beyond the UI: an intake to capture work items without signing in, public views of selected work
items, and an API and MCP server with scoped tokens so other software and AI can read and change
data. Plus what every app on the platform has: accounts with two-factor authentication, shared
workspaces with roles and invitations, one Docker deployment that updates itself from the System
page, signed images, German and English UI.

Named after [Leeroy Jenkins](https://en.wikipedia.org/wiki/Leeroy_Jenkins), who had a plan, sort
of.

**Status:** planned work and bugs live as work items in Leeroy itself (area `LR`);
how we work: [development.md](docs/development.md#workflow).

## Quick start (Docker)

Images are published to `ghcr.io/crittercorp-hq/leeroy`: `latest` (stable releases), `beta`,
`edge` (every commit on `main`). Pick the channel on the System page. Every image is signed by CI
(Sigstore), and the updater only installs signed ones.

```sh
cp .env.example .env    # set APP_URL, APP_SECRET and POSTGRES_PASSWORD
docker compose up -d
open http://localhost:3000
./update.sh             # later: back up, pull the newest image, restart
```

Details: [docs/operations/deployment.md](docs/operations/deployment.md).

## Development

```sh
corepack enable          # uses the pnpm version pinned in package.json
pnpm install
pnpm demo                # complete instance with demo data, no Docker
```

More in [docs/development.md](docs/development.md).

## Documentation

Everything lives in [`docs/`](docs/README.md): vision and requirements, architecture, platform,
operations, and architecture decision records.

## License

[GNU Affero General Public License v3.0 or later](LICENSE): use, change and run it, also
commercially; whoever runs a modified version for others offers them its source. Contributions are
accepted under the same license. Why: [ADR 0033](docs/adr/0033-license-agpl.md).
