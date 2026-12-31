import { MongoMemoryServer } from "mongodb-memory-server-core";

/** A real mongod with an empty database in memory. The first run downloads it into node_modules/.cache. */
export const startMongod = (): Promise<MongoMemoryServer> =>
  MongoMemoryServer.create({
    binary: { version: "8.3.16", downloadDir: "node_modules/.cache/mongod" },
  });
