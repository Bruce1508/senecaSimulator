import codec from "../../contracts/avatar/codec.v1.json" with { type: "json" };

/**
 * Whether `code` is an appearance of the catalogue in `contracts/avatar/codec.v1.json`: "1." and one base-36 digit per
 * category. The game's own test keeps that file equal to its catalogue.
 */
export function isAppearance(code: unknown): code is string {
  if (typeof code !== "string" || !code.startsWith(`${codec.version}.`)) return false;
  const digits = code.slice(codec.version.length + 1);
  return (
    digits.length === codec.categories.length &&
    codec.categories.every(({ choices }, i) => {
      const digit = digits.charAt(i);
      return /^[0-9a-z]$/.test(digit) && Number.parseInt(digit, 36) < choices.length;
    })
  );
}

const NICKNAME_MAX = 24;
/** Controls, unassigned and private characters and those that turn text around; the joiners that emoji and some scripts need stay. */
const UNFIT = /[[\p{C}\p{Zl}\p{Zp}]--[\u200c\u200d]]/v;

/** The nickname to keep, null for none, or undefined when `value` is not one. */
export function nickname(value: unknown): string | null | undefined {
  if (value === null) return null;
  // Bounded before it is normalized, which can make a text longer.
  if (typeof value !== "string" || value.length > NICKNAME_MAX * 8) return undefined;
  const name = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (name === "") return null;
  if (UNFIT.test(name) || [...name].length > NICKNAME_MAX) return undefined;
  return name;
}
