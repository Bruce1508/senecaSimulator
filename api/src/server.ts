import { createApp } from "./app.ts";
import { readConfig } from "./config.ts";
import { connect, prepare, SCHEMA } from "./db.ts";

/** `node src/server.ts`: the account server. It listens only once its settings and its database's indexes are right. */

const config = readConfig(process.env);
const store = await connect(config.mongo);
await prepare(store);
const server = createApp(config, store).listen(config.port, () =>
  console.log(JSON.stringify({ listening: config.port, env: config.env, schema: SCHEMA })),
);
server.requestTimeout = 15_000;
server.headersTimeout = 10_000;
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.once(signal, () => {
    server.close(() => void store.client.close());
    server.closeIdleConnections();
  });
