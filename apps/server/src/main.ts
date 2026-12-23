import { serve } from "@hono/node-server";
import { deriveUpdaterToken } from "@leeroy/updater";
import pino from "pino";
import { createAiClient } from "./ai/client.ts";
import { createApp } from "./app.ts";
import { createAuth } from "./auth/auth.ts";
import { loadConfig } from "./config.ts";
import { createDatabase } from "./db/client.ts";
import { runMigrations } from "./db/migrate.ts";
import { GITHUB_EVALUATE_JOB, githubEvaluationJobHandler } from "./github/evaluation.ts";
import { GITHUB_SYNC_JOB, githubSyncJobHandler, scheduleGitHubSyncs } from "./github/sync.ts";
import { INTAKE_JOB, intakeJobHandler } from "./intake/processing.ts";
import { JobWorker } from "./jobs/worker.ts";
import { trustedProxies } from "./lib/client-ip.ts";
import { appOrigin } from "./lib/csrf.ts";
import { SecretBox } from "./lib/secret-box.ts";
import { UpdaterClient } from "./system/updater-client.ts";

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL });

const { db, close } = createDatabase(config.DATABASE_URL);
await runMigrations(db);
log.info("database migrated");
log.info(
  { origin: appOrigin(config.APP_URL) },
  "state-changing requests are only accepted from this origin (APP_URL)",
);
const updater = config.UPDATER_URL
  ? new UpdaterClient(config.UPDATER_URL, deriveUpdaterToken(config.APP_SECRET))
  : undefined;
const auth = createAuth({
  db,
  secret: config.APP_SECRET,
  baseURL: config.APP_URL,
  breachCheck: config.PASSWORD_BREACH_CHECK
    ? {
        fetch: globalThis.fetch,
        onError: (error) => log.warn({ error }, "breached-password check unavailable, allowing"),
      }
    : undefined,
});
const secrets = new SecretBox(config.APP_SECRET);
const ai = createAiClient({ db, secrets, fetch: globalThis.fetch });
const app = createApp({
  db,
  auth,
  appUrl: config.APP_URL,
  version: config.APP_VERSION,
  webDist: config.WEB_DIST,
  updater,
  secrets,
  fetch: globalThis.fetch,
  ai,
  proxies: trustedProxies(config.TRUSTED_PROXIES),
  log,
});
// Handlers are registered per kind by the features that enqueue jobs (ADR 0107).
const jobs = new JobWorker({ db, log });
jobs.register(INTAKE_JOB, intakeJobHandler({ db, ai }));
jobs.register(GITHUB_SYNC_JOB, githubSyncJobHandler({ db, secrets, fetch: globalThis.fetch, log }));
jobs.register(GITHUB_EVALUATE_JOB, githubEvaluationJobHandler({ db, ai }));
jobs.every((now) => scheduleGitHubSyncs(db, now));
jobs.start();
const server = serve({ fetch: app.fetch, port: config.PORT }, ({ port }) => {
  log.info({ port, url: config.APP_URL, version: config.APP_VERSION }, "Leeroy is listening");
});

async function shutdown(signal: string) {
  log.info({ signal }, "shutting down");
  server.close();
  await jobs.stop();
  await close();
  process.exit(0);
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
