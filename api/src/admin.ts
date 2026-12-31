import { readConfig } from "./config.ts";
import { connect, prepare, SCHEMA } from "./db.ts";

/** `node src/admin.ts migrate` prepares the database; `… sign-out-everyone` revokes every session (docs/AUTH.md). */

const [task] = process.argv.slice(2);
if (task !== "migrate" && task !== "sign-out-everyone")
  throw new Error("give one of: migrate, sign-out-everyone");
const store = await connect(readConfig(process.env).mongo);
try {
  if (task === "migrate") {
    await prepare(store);
    console.log(`schema ${SCHEMA} is ready`);
  } else {
    const { deletedCount } = await store.sessions.deleteMany({});
    console.log(`${deletedCount} sessions revoked`);
  }
} finally {
  await store.client.close();
}
