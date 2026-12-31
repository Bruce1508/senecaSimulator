import { type Collection, type Db, MongoClient, type ObjectId } from "mongodb";
import type { Config } from "./config.ts";

export interface User {
  _id: ObjectId;
  issuer: string;
  subject: string;
  nickname: string | null;
  appearanceCode: string | null;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Ids of transactions and sessions are kept as SHA-256: what is read from the database cannot be used in a browser. */
export interface Transaction {
  _id: string;
  /** `proof`: the owner of `userId` has just been checked again and may delete the account. */
  kind: "login" | "delete" | "proof";
  browser?: string;
  nonce?: string;
  verifier?: string;
  context?: "title" | "pause";
  userId?: ObjectId;
  sessionKey?: string;
  createdAt: Date;
  expiresAt: Date;
}

/** A deleted account's identity, as a hash, for as long as a sign-in begun before the deletion could still end. */
interface Deletion {
  _id: string;
  deletedAt: Date;
  expiresAt: Date;
}

export interface Store {
  readonly client: MongoClient;
  readonly db: Db;
  readonly users: Collection<User>;
  readonly sessions: Collection<{ _id: string }>;
  readonly transactions: Collection<Transaction>;
  readonly deletions: Collection<Deletion>;
}

/** Raised with every change of what `prepare` makes; a server refuses a database that a newer one has prepared. */
export const SCHEMA = 1;

const INDEXES = {
  users: [{ name: "identity", key: { issuer: 1, subject: 1 }, unique: true }],
  sessions: [
    { name: "expiry", key: { expires: 1 }, expireAfterSeconds: 0 },
    { name: "owner", key: { "session.userId": 1 } },
  ],
  authTransactions: [
    { name: "expiry", key: { expiresAt: 1 }, expireAfterSeconds: 0 },
    { name: "owner", key: { userId: 1 } },
  ],
  deletions: [{ name: "expiry", key: { expiresAt: 1 }, expireAfterSeconds: 0 }],
} as const;

export async function connect({ uri, db: name }: Config["mongo"]): Promise<Store> {
  const client = new MongoClient(uri, {
    appName: "playseneca-api",
    serverSelectionTimeoutMS: 5_000,
    connectTimeoutMS: 5_000,
    socketTimeoutMS: 10_000,
    writeConcern: { w: "majority", wtimeoutMS: 5_000 },
  });
  await client.connect();
  const db = client.db(name);
  return {
    client,
    db,
    users: db.collection("users"),
    sessions: db.collection("sessions"),
    transactions: db.collection("authTransactions"),
    deletions: db.collection("deletions"),
  };
}

/** Makes the indexes and checks that they are the ones the server relies on. Safe to run again, and it changes no document. */
export async function prepare({ db }: Store): Promise<void> {
  const meta = db.collection<{ _id: string; version: number }>("meta");
  const found = await meta.findOne({ _id: "schema" });
  if (found !== null && found.version > SCHEMA)
    throw new Error(`the database has schema ${found.version}; this server knows ${SCHEMA}`);
  for (const [collection, wanted] of Object.entries(INDEXES)) {
    await db.collection(collection).createIndexes(wanted.map((index) => ({ ...index })));
    const made = await db.collection(collection).indexes();
    for (const index of wanted) {
      const match = made.find(({ name }) => name === index.name);
      const same =
        JSON.stringify(match?.key) === JSON.stringify(index.key) &&
        (match?.unique === true) === "unique" in index &&
        (match?.expireAfterSeconds === 0) === "expireAfterSeconds" in index;
      if (!same) throw new Error(`index ${collection}.${index.name} is not the one expected`);
    }
  }
  await meta.updateOne({ _id: "schema" }, { $set: { version: SCHEMA } }, { upsert: true });
}
