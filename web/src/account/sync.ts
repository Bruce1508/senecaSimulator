import type { Profile, Server } from "./api";
import type { Hint } from "./hint";

/**
 * Whose character the player wears, and what of it the account has. Looks are codes here (`encode`): this file knows
 * neither the page nor the game. The rules (docs/AUTH.md):
 *
 * - The guest's own save is never changed by an account, and comes back at sign-out.
 * - An edit belongs to whoever the character was when the creator opened: the guest, or one account. It is sent only
 *   there, and only over a look the player has seen; over any other the player chooses.
 * - A look is changed only while the game stands still (`Wardrobe.wear`).
 */

export type Guest =
  | { readonly kind: "saved"; readonly code: string }
  | { readonly kind: "absent" | "unreadable" | "unavailable" };

/** What the game lends: its character, once there is one, and this browser's save. */
export interface Wardrobe {
  worn(): string;
  /** Puts `code` on, unless the game is being played or the creator is open: then false. */
  wear(code: string): boolean;
  /** Whether this version of the game has every choice of `code`. */
  knows(code: string): boolean;
  read(): Guest;
  save(code: string): boolean;
}

export type Phase = "guest" | "checking" | "unreachable" | "in" | "expired" | "leaving";
/** `waiting`: the account has a look, and the game has no character yet to put it on. */
export type Sync = "none" | "waiting" | "saved" | "saving" | "unsynced" | "conflict" | "newer";
/** What the player should be told once. */
export type Notice = "expired" | "other-account" | "signed-out" | "dropped" | "unkept";

/** How often a nickname is sent again after a change elsewhere. */
const NAME_TRIES = 4;

/** `nickname` as the server keeps it (api/src/codec.ts, contracts/account/nickname.v1.json). */
export const canonical = (nickname: string | null): string | null =>
  nickname?.normalize("NFC").trim().replace(/\s+/gu, " ") || null;

interface Edit {
  code: string;
  readonly account: string;
  /** The account's look that this edit was made over, or undefined when the player has not seen it. */
  base: string | null | undefined;
  /** The looks sent: whichever of them the account has is the player's own. */
  readonly sent: Set<string>;
  /** The revision last sent for. While the account still has it, that request may be on its way. */
  over: number | undefined;
}

interface Owned {
  readonly account: string;
  look: string | null | undefined;
}

export interface Before {
  /** The guest pressed Done while it was being found out who is signed in. */
  readonly edited: boolean;
  /** … and the browser did not store it. */
  readonly unsaved: boolean;
}

export class Account {
  readonly #server: Server;
  readonly #hint: { read(): Hint; write(hint: Exclude<Hint, "unknown">): void };
  readonly #changed: () => void;
  phase: Phase = "guest";
  profile: Profile | undefined;
  sync: Sync = "none";
  notice: Notice | undefined;
  /** The guest's saved look, to be offered to an account that has none. */
  offer: string | undefined;
  #brought: string | undefined;
  #edit: Edit | undefined;
  #wardrobe: Wardrobe | undefined;
  /** The look the guest wears without an account. */
  #guest: string | undefined;
  /** The guest changed the look while it was not known whether an account has one, or where nothing could store it. */
  #edited = false;
  #unsaved = false;
  /**
   * Whose the look on the character is, and what that account had when it was put on; undefined for the guest's. It
   * changes only with the character, so that it still names the owner of an edit after somebody else has signed in.
   */
  #seen: Owned | undefined;
  /** The session ended by itself: what was being changed in it waits for the same account. */
  #ended = false;
  /** A look to put on when the game next stands still. */
  #next: string | undefined;
  /** The account's look has not been compared with the one worn. */
  #undecided = false;
  #fresh = false;
  /** Raised when the account changes or ends: what was asked before must not be answered after. */
  #epoch = 0;
  #checks = 0;
  #writing = false;
  #leaving: string | undefined;

  constructor(
    server: Server,
    hint: { read(): Hint; write(hint: Exclude<Hint, "unknown">): void },
    changed: () => void,
  ) {
    this.#server = server;
    this.#hint = hint;
    this.#changed = changed;
  }

  /** What the guest did while this was still being downloaded. */
  before({ edited, unsaved }: Before): void {
    this.#edited = edited;
    this.#unsaved = unsaved;
  }

  /** The edit the account does not have yet. */
  get edit(): string | undefined {
    return this.#edit?.code;
  }

  /** A look from the game's `www` address, to be asked about once there is a character that can wear it. */
  get brought(): string | undefined {
    return this.#wardrobe === undefined ? undefined : this.#brought;
  }

  /** The account whose character is worn. */
  get owner(): string | undefined {
    return this.#seen?.account;
  }

  /** Whether the look still worn, and perhaps being changed, is of an account that has been left. */
  get stray(): boolean {
    if (this.#seen === undefined) return false;
    return this.profile === undefined ? !this.#ended : this.profile.account !== this.#seen.account;
  }

  /** Whether closing the page would lose something. */
  get loses(): boolean {
    return this.#edit !== undefined;
  }

  /** Whether everything the guest did is stored, so that the page may be left and come back to. */
  get stored(): boolean {
    return !this.#unsaved && this.#edit === undefined;
  }

  /** This browser's own look. */
  get own(): string | undefined {
    const guest = this.#wardrobe?.read();
    return guest?.kind === "saved" ? guest.code : undefined;
  }

  /** This browser's own look, where it differs from the account's. */
  get here(): string | undefined {
    const { own } = this;
    return own === (this.edit ?? this.profile?.appearanceCode) ? undefined : own;
  }

  /** The character is there. */
  lend(wardrobe: Wardrobe): void {
    this.#wardrobe = wardrobe;
    this.#guest = wardrobe.worn();
    if (this.#brought !== undefined) this.receive(this.#brought);
    this.rest();
  }

  /** The game stands still: a look that waited is put on. */
  rest(): void {
    if (this.#undecided) this.#decide();
    const next = this.#next;
    if (next !== undefined && this.#wardrobe?.wear(next)) {
      this.#next = undefined;
      this.#seen = this.#whose(next);
    }
    this.#changed();
  }

  #whose(code: string): Owned | undefined {
    const { profile } = this;
    const edit = this.#edit;
    if (edit?.code === code) return { account: edit.account, look: edit.base };
    if (profile === undefined) return undefined;
    const { account, appearanceCode: look } = profile;
    return look === null || look === code ? { account, look } : undefined;
  }

  /**
   * Done was pressed on `code`. Says where it went: to the account, into this browser, no further than this page, or
   * nowhere, because the account it was made in has been left.
   */
  keep(code: string): "account" | "browser" | "memory" | "dropped" {
    const { phase } = this;
    const seen = this.#seen;
    // An older message would stand where the player looks for what became of this change.
    this.notice = undefined;
    if (seen !== undefined) {
      if (this.stray) {
        this.notice = this.profile === undefined ? "unkept" : "dropped";
        this.#changed();
        return "dropped";
      }
      if (this.#edit !== undefined) this.#edit.code = code;
      else this.#begin(seen.account, code, seen.look);
      this.#next = undefined;
      if (this.profile === undefined) this.#wait();
      else void this.#flush();
      return "account";
    }
    this.#guest = code;
    const stored = this.#wardrobe?.save(code) ?? false;
    this.#unsaved = !stored;
    this.#next = undefined;
    if (phase !== "guest" && phase !== "leaving") this.#edited = true;
    if (phase === "in") {
      this.#edit = undefined;
      this.#decide();
    }
    this.#changed();
    return stored ? "browser" : "memory";
  }

  /** The session ended before the account had the edit, which waits for it. */
  #wait(): void {
    this.phase = "expired";
    this.sync = "unsynced";
    this.notice = "expired";
    this.#changed();
  }

  /** Asks the server who is signed in. `fresh`: the player has just been to sign in. */
  async check(fresh = false): Promise<void> {
    const was = this.phase;
    const asked = ++this.#checks;
    const epoch = this.#epoch;
    if (was !== "in" && was !== "expired") this.phase = "checking";
    this.#changed();
    const found = await this.#server.session();
    if (asked !== this.#checks || epoch !== this.#epoch) return;
    if (this.phase === "checking") this.phase = was === "checking" ? "guest" : was;
    if (found === "unreachable") {
      if (this.phase !== "in" && this.phase !== "expired") this.phase = "unreachable";
      return void this.#changed();
    }
    if (found === "signed-out") return this.#gone();
    this.#enter(found, fresh);
  }

  /** The server knows no session of this browser. */
  #gone(): void {
    const hint = this.#hint.read();
    if (this.phase === "expired") return void this.#changed();
    const had = this.profile !== undefined;
    // Only an explicit sign-out, here or in another tab, takes the hint away before the session is gone.
    const ended = hint !== "out" && hint !== "leaving";
    this.#hint.write(ended ? "expired" : "out");
    this.#ended = ended;
    if (ended && this.#edit !== undefined) {
      this.#epoch++;
      this.#writing = false;
      this.profile = undefined;
      return void this.#wait();
    }
    this.#drop();
    this.phase = "guest";
    if (had || hint === "in") this.notice = ended ? "expired" : "signed-out";
    this.rest();
  }

  #enter(profile: Profile, fresh: boolean): void {
    const before = this.profile?.account ?? this.#edit?.account ?? this.#seen?.account;
    if (before !== undefined && before !== profile.account) {
      this.notice = this.#edit === undefined ? "other-account" : "dropped";
      this.#drop();
    } else if (this.profile === undefined) this.notice = undefined;
    const known = this.profile;
    // A sign-out still waiting for its answer ended the session before this one.
    if (known === undefined) this.#epoch++;
    this.#leaving = undefined;
    this.#hint.write("in");
    this.phase = "in";
    this.#fresh ||= fresh;
    if (known !== undefined && profile.revision < known.revision) return void this.#changed();
    this.#adopt(profile);
    if (known === undefined || this.#edit !== undefined) this.#undecided = true;
    if (known === undefined && profile.appearanceCode !== null) this.sync = "waiting";
    this.rest();
  }

  #adopt(profile: Profile): void {
    const known = this.profile;
    if (known !== undefined && profile.revision < known.revision) return;
    this.profile = profile;
    if (profile.appearanceCode !== null) this.offer = undefined;
    const edit = this.#edit;
    if (edit === undefined) {
      if (known?.appearanceCode !== profile.appearanceCode) this.#undecided = true;
      return;
    }
    if (profile.appearanceCode !== null && edit.sent.has(profile.appearanceCode))
      edit.base = profile.appearanceCode;
  }

  /** Compares the account's look with the one worn, once both are known. */
  #decide(): void {
    const wardrobe = this.#wardrobe;
    const { profile } = this;
    if (wardrobe === undefined || profile === undefined) return;
    this.#undecided = false;
    const fresh = this.#fresh;
    this.#fresh = false;
    const edited = this.#edited || this.#unsaved;
    this.#edited = false;
    if (this.#edit !== undefined) return void this.#flush();
    const { appearanceCode } = profile;
    if (appearanceCode === null) {
      this.sync = "none";
      this.#next ??= wardrobe.worn();
      const guest = wardrobe.read();
      if (this.#unsaved) this.offer = this.#guest;
      else if ((fresh || edited) && guest.kind === "saved") this.offer = guest.code;
    } else if (!wardrobe.knows(appearanceCode)) this.sync = "newer";
    else if (edited && this.#guest !== undefined && this.#guest !== appearanceCode) {
      this.#begin(profile.account, this.#guest, undefined);
      this.sync = "conflict";
    } else {
      this.sync = "saved";
      this.#next = appearanceCode;
    }
  }

  #begin(account: string, code: string, base: string | null | undefined): void {
    const sent = this.#edit?.account === account ? this.#edit.sent : new Set<string>();
    this.#edit = { code, account, base, sent, over: undefined };
  }

  /** Sends the edit until the account has it, one request at a time; an edit made meanwhile goes next. */
  async #flush(): Promise<void> {
    if (this.#writing) return;
    this.#writing = true;
    const epoch = this.#epoch;
    for (;;) {
      const edit = this.#edit;
      const { profile } = this;
      if (edit === undefined || profile === undefined || this.phase !== "in") break;
      const { appearanceCode } = profile;
      if (appearanceCode === edit.code && edit.over !== profile.revision) {
        this.#edit = undefined;
        if (this.#seen?.account === edit.account) this.#seen.look = appearanceCode;
        else this.#next = appearanceCode;
        this.sync = "saved";
        this.#unsaved = false;
        break;
      }
      if (appearanceCode !== null && !(this.#wardrobe?.knows(appearanceCode) ?? true)) {
        this.sync = "newer";
        break;
      }
      if (appearanceCode !== edit.base) {
        this.sync = "conflict";
        break;
      }
      this.sync = "saving";
      this.#changed();
      edit.sent.add(edit.code);
      edit.over = profile.revision;
      const answer = await this.#server.change(profile, { appearanceCode: edit.code });
      if (epoch !== this.#epoch) return;
      if (answer.kind === "made" || answer.kind === "conflict") {
        // A refusal that names the revision just sent would be refused again for ever.
        const stuck = answer.kind === "conflict" && answer.profile.revision <= profile.revision;
        this.#adopt(answer.profile);
        if (!stuck) continue;
      }
      if (answer.kind === "newer") {
        this.#adopt(answer.profile);
        this.sync = "newer";
        break;
      }
      this.sync = "unsynced";
      if (answer.kind === "signed-out" || answer.kind === "csrf") void this.check();
      break;
    }
    this.#writing = false;
    this.rest();
  }

  /** Tries again to save what is unsynced. */
  retry(): void {
    if (this.phase === "leaving") void this.#leave();
    else if (this.#edit !== undefined && this.phase === "in") void this.#flush();
    else void this.check();
  }

  /** Ends a conflict: the account's look is put on, or the edit replaces it. */
  choose(which: "account" | "mine"): void {
    const edit = this.#edit;
    const code = this.profile?.appearanceCode;
    if (edit === undefined || code === undefined || code === null) return;
    if (which === "account") return void this.discard();
    edit.base = code;
    this.#seen = { account: edit.account, look: code };
    void this.#flush();
  }

  /** Saves this browser's own look to the account, over the one it has now. */
  bring(code: string): void {
    if (this.profile === undefined) return;
    this.offer = undefined;
    this.#begin(this.profile.account, code, this.profile.appearanceCode);
    this.#next = code;
    void this.#flush();
    this.rest();
  }

  skip(): void {
    this.offer = undefined;
    this.#changed();
  }

  /** `code` is this browser's look at the game's `www` address, which keeps a save of its own. */
  receive(code: string): void {
    const known = this.#wardrobe?.knows(code) ?? true;
    this.#brought = known && this.own !== code ? code : undefined;
    this.#changed();
  }

  /** Answers `brought`: yes makes it this browser's look, and never an account's unasked. */
  take(yes: boolean): void {
    const code = this.brought;
    this.#brought = undefined;
    if (yes && code !== undefined) {
      this.#guest = code;
      this.#unsaved = !(this.#wardrobe?.save(code) ?? false);
      if (this.#edit === undefined && (this.profile?.appearanceCode ?? null) === null) {
        this.#next = code;
        if (this.profile !== undefined) this.offer = code;
      }
    }
    this.rest();
  }

  /** `shown`: the nickname the player saw beside the field. One that has changed since is not written over unasked. */
  async rename(
    nickname: string | null,
    shown = this.profile?.nickname ?? null,
  ): Promise<"saved" | "invalid" | "changed" | "failed"> {
    const name = canonical(nickname);
    const epoch = this.#epoch;
    for (let tries = 0; tries < NAME_TRIES; tries++) {
      const { profile } = this;
      if (profile === undefined) return "failed";
      if (profile.nickname !== shown) return profile.nickname === name ? "saved" : "changed";
      const answer = await this.#server.change(profile, { nickname: name });
      if (epoch !== this.#epoch) return "failed";
      if (answer.kind === "nickname") return "invalid";
      if (answer.kind !== "made" && answer.kind !== "conflict") {
        if (answer.kind === "signed-out" || answer.kind === "csrf") void this.check();
        return "failed";
      }
      this.#adopt(answer.profile);
      this.rest();
      if (answer.kind === "made") return "saved";
      if (answer.profile.revision <= profile.revision) return "failed";
    }
    return "failed";
  }

  /** Signs out: what is private goes from the page at once, whatever the server answers. */
  async signOut(): Promise<void> {
    this.#leaving = this.profile?.csrf;
    this.#ended = false;
    this.#drop();
    this.phase = "leaving";
    this.#hint.write("leaving");
    this.rest();
    await this.#leave();
  }

  /** At a new visit: ends a sign-out that was not confirmed, or asks who is signed in. */
  resume(fresh: boolean): void {
    if (this.#hint.read() === "leaving") {
      this.phase = "leaving";
      void this.#leave();
    } else void this.check(fresh);
  }

  async #leave(): Promise<void> {
    const epoch = this.#epoch;
    const found = this.#leaving ?? (await this.#server.session());
    if (epoch !== this.#epoch) return;
    if (found === "unreachable") return void this.#changed();
    const answer =
      found === "signed-out"
        ? "done"
        : await this.#server.logout(typeof found === "string" ? found : found.csrf);
    if (epoch !== this.#epoch || answer === "unreachable") return void this.#changed();
    this.#leaving = undefined;
    this.phase = "guest";
    if (answer === "other") return void this.check();
    this.#hint.write("out");
    this.notice = "signed-out";
    this.#changed();
  }

  /** Another tab wrote the hint. */
  hinted(fresh: boolean): void {
    const hint = this.#hint.read();
    if (hint === "in") return void this.check(fresh);
    if (hint !== "expired") this.#ended = false;
    if (this.phase === "guest" || this.phase === "unreachable") return void this.#changed();
    // Whether the session has ended is the server's to say, and an edit made in it stays.
    if (hint === "expired") return void this.check();
    const told = this.phase === "leaving" && this.notice === "unkept";
    this.#leaving = hint === "leaving" ? this.profile?.csrf : undefined;
    this.#drop();
    this.phase = hint === "leaving" ? "leaving" : "guest";
    if (!told) this.notice = hint === "leaving" ? undefined : "signed-out";
    this.rest();
  }

  /** Gives up the edit: what the account has, or without one the guest's own look, is put on. */
  discard(): void {
    if (this.phase === "expired") {
      this.#drop();
      this.phase = "guest";
      this.notice = undefined;
    } else {
      this.#edit = undefined;
      this.#unsaved = false;
      this.#undecided = true;
      if (this.profile?.appearanceCode === null) this.#restore();
    }
    this.rest();
  }

  #restore(): void {
    this.#next = this.#unsaved ? this.#guest : (this.own ?? this.#guest);
  }

  /** Forgets the account, and has the guest's own look put back. */
  #drop(): void {
    if (this.profile !== undefined || this.#edit !== undefined) this.#restore();
    this.#epoch++;
    this.#writing = false;
    this.profile = undefined;
    this.#edit = undefined;
    this.offer = undefined;
    this.#undecided = this.#fresh = false;
    this.sync = "none";
  }
}
