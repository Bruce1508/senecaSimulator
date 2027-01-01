# Phase 6A.1: authentication, data integrity and reliability audit

2026-12-31, on `main` at `9a4c9b6` plus the change this report came with, live since 2027-01-01.

**Recommendation: NO-GO for the next phase until the owner has tried the live page with a real account (the first step at the end). Everything that can be checked without one passes.**

## Findings

"Reproduced" means a test or script failed on `9a4c9b6` and passes now, unless the row says otherwise. Findings 1 to 3 are the supplied audit's; the rest were found here.

| # | Finding | Severity | Status |
|---|---|---|---|
| 1 | A character being edited as account A was saved to B, or over the guest's save, after a switch, a sign-out or an expired session | High | Confirmed, fixed |
| 2 | A nickname with spare spaces or accents typed in parts was saved but reported as changed elsewhere; saving it again wrote it over and over | Medium (the audit said High: the right name was stored) | Confirmed, fixed |
| 3 | No sign-in and no account management at `www.playseneca.online` | Medium | Confirmed, fixed in code |
| 4 | A guest's edit went into an empty account unasked when another tab signed in | High | Confirmed, fixed |
| 5 | A guest's finished edit was taken off the character when an account came and went meanwhile; the save was right | Low | Confirmed, fixed |
| 6 | Two presses of Save sent a nickname twice | Low | Confirmed, fixed |
| 7 | A sign-out answered late ended the sign-in that came after it | Medium, narrow | Confirmed (review), fixed |
| 8 | Saving this browser's look while an edit was on its way asked about a conflict with the player's own edit | Low | Confirmed (review), fixed |
| 9 | With browser storage full, signing out brought back an older guest look | Low | Confirmed (review), fixed |
| 10 | After an account message, the account line no longer said whether a later edit was saved | Low | Seen in the new browser tests, fixed |
| 11 | A look saved while a nickname was being typed threw the typing away and took the keyboard from the field | Low | Found by reading (review), fixed; not reproduced on the old code |
| 12 | 12 of 64 smoke tests failed on the live page | Medium | No longer fails: 64 of 64. The cause, Cloudflare's injected Web Analytics script against the page's policy, comes from the record of that day and was not provoked again |
| 13 | The Google redirect address is inconsistent | None | Rejected for the code: one fixed callback, asserted by an API test. Google's console was not opened |

No defect was found in the server's handling of concurrent saves, sessions, deletion with a second sign-in, or cancelled sign-ins.

## Causes and fixes

**Edits (1, 4, 5).** `sync.ts` remembered which look the player had seen, but not whose it was, and forgot it as soon as somebody else signed in. Done then used whoever was signed in at that moment. The owner is now stored with the look and changes only when the character is dressed. Done can reach only that owner. When that account has been left, the creator closes and the account line says that the change was not saved. When the session merely ended, the edit waits for the same account.

**Nicknames (2, 6, 11).** The page compared what was typed with what the server stored after normalising it. Both now follow `contracts/account/nickname.v1.json`. An accepted answer is final, only a real conflict is tried again, with four tries at most, and a name changed on another device is asked about. The field no longer cuts off accents or emoji.

**`www` (3).** The server answers one exact origin. That is deliberate and unchanged. At `www.`, a visitor without a save moves to the game's own address. One with a save keeps playing, and the account line leads across with the look's code after the `#`, which browsers do not send to a server. The game's own address asks before using it. The save at `www.` is never changed.

**Late answers (7, 8, 9).** A new sign-in invalidates older answers; looks already sent are still recognised; a look that could not be stored is preferred to the older stored one.

## Tests

| Suite | Before | After |
|---|---|---|
| Supplied `PlaySeneca-6A-checks.mjs`, unmodified | 4 of 11 | **11 of 11** |
| `make verify-web`: Vitest / Playwright | 424 / not run | 447 / 68 |
| `make verify-api` | 36 | 37 |
| `make verify-py` | not run | 242 |
| `e2e:accounts`, Chromium and WebKit | 67 | 95 |
| `e2e:webkit` | not run (the copy had no build) | 21 |
| `release:verify` (build, check, smoke in Chrome and WebKit) | not run | passes, 64 |
| The 64 smoke tests on the live page, read only | 64 | 64 |
| `release:preflight` | not run | passes, with two gates waived by the owner |

- `make verify` was run as its three parts.
- `release:preflight` refused until the gates were gone through again for the new package, `44df989b…`, built from `b8ae377`.
- CI runs the account tests in two parts, since 32 tests no longer fit one job's 30 minutes.
- New tests include 600 random histories with the creator open while people sign in and out.
- Independent reviews found 7, 8, 9 and 11, three faults in this change, one weak test and two guards without a test. All were corrected. The last corrections (the keyboard in 11, the `www` question after a failed download, and the tests) were tested but not reviewed again.
- In the last review 16 faults were put into `sync.ts` on purpose. The tests caught 14, one changed nothing a player could see, and one showed a missing test, which is there now.

Also covered by the browser tests, in both engines: guest to account, two devices in conflict, Google opened in another tab, a cancelled sign-in, blocked cookies and storage, no network, a server that is slow or never answers, expiry, sign-out, and deletion after signing in again. A lost answer is covered in Vitest only.

## Performance

Measured 2026-12-31 on an Apple M4 Pro, Chrome 159 headless with Metal, 1440×900 at DPR 1.5, a guest on the real bake. "Before" is built from `9a4c9b6` and has the live package's digest. Medians of five first visits and two six-second walks, in turn. Taken before the last corrections, which add 62 bytes to the package, not gzipped.

| | Before | After |
|---|---|---|
| Playable, ms | 766 | 778 |
| Character there, ms | 2,185 | 2,195 |
| Frame p95 / longest, ms | 16.7 / 16.8 | 16.8 / 16.8 |
| Requests / to another host | 23 / 0 | 23 / 0 |
| JS of a first visit, gzipped bytes | 472,509 | 472,888 (+379) |
| Account dialog, gzipped bytes, on demand | 6,313 | 6,966 (+653) |

With five visits, 10 to 12 ms is not evidence of a slowdown or of none. Not measured in Safari or on the M1. No graphics, movement or physics code changed.

## Live since 2027-01-01

Merged as #51 (`b8ae377`) and deployed with the owner's approval: package `44df989b…`, Pages deployment `6ace818c`. To go back, use `cf37b908`. The owner waived gates D (M1) and F (three players) for this deployment; neither was met.

Checked on `https://playseneca.online` as a guest, in Chrome and Playwright's WebKit: all 31 files are the package's, 64 of 64 smoke tests pass, `http` goes to `https`, and the page asks the account server nothing. At `www.`, a visitor without a save is taken to the game's own address; with one, the game stays there, the account line leads across, and the look is used only after a yes.

## Not verified

- Anything that needs a real account on the live page: no one has signed in there since the deployment.
- Apple's Safari, and a second physical computer. WebKit in Playwright and separate browser contexts stood in for them.
- Saving a character or deleting an account in production. The live database was not touched.
- The redirect addresses listed in Google's console.
- A tab opened before the release keeps the old code, and its defects, until it is reloaded.

## What the owner has to do

1. On the live page, with a test account, in Safari and on a second computer: save a character, switch accounts with the creator open, and save a nickname with Vietnamese accents.
2. In Google's console, check that the only redirect address is `https://api.playseneca.online/v1/auth/google/callback`.
3. Keep Cloudflare's Web Analytics and Email Obfuscation off, and add no redirect from `www.`: it would cut players off from the characters saved there.
4. Finish Google's check of the branding.

The next phase can start when 1 is done without a new finding.
