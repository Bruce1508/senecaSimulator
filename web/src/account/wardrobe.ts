import { type Appearance, decode, encode, read, save } from "../avatar/appearance";
import type { Wardrobe } from "./sync";

/** What the game lends the account dialog: the character, and the way to close the creator. */
export interface Lent extends Wardrobe {
  /** Closes the creator without keeping anything. Says whether it was open. */
  quit(): boolean;
}

/**
 * The game's character for `sync.ts`, which knows looks only by their codes. `wear` puts a look on, or returns false
 * where that would change it under the player's eyes.
 */
export function wardrobe(
  worn: () => Appearance,
  wear: (look: Appearance) => boolean,
  quit: () => boolean,
): Lent {
  const known = <T>(code: string, use: (look: Appearance) => T, otherwise: T): T => {
    const look = decode(code);
    return look === undefined ? otherwise : use(look);
  };
  return {
    worn: () => encode(worn()),
    wear: (code) => known(code, wear, false),
    knows: (code) => decode(code) !== undefined,
    read: () => {
      const saved = read();
      return saved.kind === "saved" ? { kind: "saved", code: encode(saved.look) } : saved;
    },
    save: (code) => known(code, save, false),
    quit,
  };
}
