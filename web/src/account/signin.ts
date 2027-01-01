import { byId, element } from "../dom";
import { type Context, leaveFor, type Profile, type Refusal, remove, server } from "./api";
import { home } from "./entry";
import googleG from "./google-g.png?inline";
import { readHint, writeHint } from "./hint";

/**
 * The page a sign-in leaves from and comes back to (`/signin/`), and where an account can be managed and deleted without
 * the game. After the `#` stands one of the words below and where the player came from; anything else shows the account.
 */

const main = byId("signin", HTMLElement);
const FRESH_KEY = "seneca.account.fresh";

const button = (text: string, run: () => void, className = "") => {
  const made = element("button", { type: "button", className }, text);
  made.addEventListener("click", run);
  return made;
};
const paragraph = (text: string, className = "") => element("p", { className }, text);
const menu = (...children: Node[]) => element("div", { className: "menu" }, ...children);

function show(title: string, ...content: (Node | string)[]): void {
  document.title = `${title} · Seneca Simulator`;
  const heading = element("h1", { tabIndex: -1 }, title);
  main.replaceChildren(heading, ...content);
  heading.focus();
}

const toGame = () => window.location.replace("/");
/** The way back: into this tab from the title, to the waiting tab from anywhere else. */
const back = (context: Context, text = "Continue as guest") =>
  context === "title"
    ? button(text, toGame)
    : paragraph(
        "Your game is still open in its own tab. You can close this one and go back to it.",
      );

function google(run: () => void): HTMLButtonElement {
  const made = button("", run, "google");
  made.append(
    element("img", { src: googleG, alt: "", width: 20, height: 20 }),
    element("span", {}, "Continue with Google"),
  );
  return made;
}

const REASONS: Partial<Record<Refusal, string>> = {
  busy: "There were too many tries from this network. Wait ten minutes, then try again.",
  provider: "Google could not be reached. Try again in a moment.",
};

async function start(context: Context, csrf?: string): Promise<void> {
  show("Opening Google…", paragraph("Choose the account you want to use."));
  const answer = await leaveFor(context, csrf);
  if (typeof answer === "object") return window.location.replace(answer.url);
  show(
    "Google did not open",
    paragraph(REASONS[answer] ?? "The account server did not answer. Check your connection."),
    menu(
      button("Try again", () => void start(context, csrf), "primary"),
      csrf === undefined ? back(context) : button("Cancel", () => void manage()),
    ),
  );
}

function done(context: Context): void {
  writeHint("in");
  if (context === "title") {
    try {
      sessionStorage.setItem(FRESH_KEY, "1");
    } catch {
      // Then the game offers the guest's character under Account only.
    }
    return void toGame();
  }
  show(
    "You are signed in",
    paragraph("Close this tab and go back to your game. It is paused where you left it."),
  );
}

const STOPPED = {
  expired: [
    "This sign-in took too long",
    "For safety it works once and for ten minutes. Nothing was changed.",
  ],
  cookies: [
    "Your browser blocked the sign-in",
    "It needs a cookie from the account server. Allow cookies for this site, then try again.",
  ],
  failed: ["The sign-in did not work", "Google's answer could not be used. Nothing was changed."],
} as const;

function stopped(why: keyof typeof STOPPED, context: Context): void {
  const [title, text] = STOPPED[why];
  show(
    title,
    paragraph(text),
    menu(
      google(() => void start(context)),
      back(context),
    ),
  );
}

function otherAccount(): void {
  show(
    "That was another Google account",
    paragraph("Nothing was deleted. To delete this account, choose the one you signed in with."),
    menu(
      button("Choose again", () => void manage("delete"), "primary"),
      button("Keep my account", () => void manage()),
    ),
  );
}

async function erase(profile: Profile): Promise<void> {
  show("Deleting…", paragraph("Please keep this page open."));
  const answer = await remove(profile.csrf);
  if (answer === "done") {
    writeHint("out");
    return show(
      "Your account is deleted",
      paragraph(
        "Your PlaySeneca profile and its character are gone, and every device is signed out. The character saved in this browser is still here, and your Google account is unchanged.",
      ),
      menu(element("a", { className: "button primary", href: "/" }, "Play as guest")),
    );
  }
  if (answer === "reauth") return manage("delete");
  if (answer === "signed-out" || answer === "csrf") {
    // Another tab signed out, changed the account or deleted it: which of them, this page cannot know.
    writeHint("in");
    return show(
      "This page did not delete your account",
      paragraph(
        "The sign-in it was for has ended. If you deleted the account in another tab, it is gone. If not, sign in and delete it again.",
      ),
      menu(button("Check my account", () => void manage(), "primary")),
    );
  }
  show(
    "Your account is not deleted yet",
    paragraph("The account server did not confirm it. Check your connection, then try again."),
    menu(
      button("Try again", () => void erase(profile), "primary"),
      button("Keep my account", () => void manage()),
    ),
  );
}

/** What the browser's session belongs to, or a page that says why it cannot be told. */
async function current(): Promise<Profile | undefined> {
  show("Account", paragraph("Checking your sign-in…"));
  const found = await server.session();
  if (typeof found === "object") return found;
  if (found === "unreachable")
    show(
      "Your account could not be reached",
      paragraph("Check your connection, then try again."),
      menu(
        button("Try again", () => window.location.reload(), "primary"),
        button("Back to the game", toGame),
      ),
    );
  else {
    // Nobody signed out here: a game in another tab may hold a change for the session that ended.
    writeHint(["in", "expired"].includes(readHint()) ? "expired" : "out");
    show(
      "You are not signed in",
      paragraph("Sign in to manage or delete your PlaySeneca account."),
      menu(
        google(() => void start("title")),
        back("title", "Back to the game"),
      ),
    );
  }
  return undefined;
}

const who = ({ hint }: Profile) => (hint === null ? "with Google" : `with Google as ${hint}`);
const WHAT_GOES =
  "This removes your PlaySeneca profile and the character in your account, and signs out every device. The character saved in this browser stays. Your Google account is not touched.";

async function manage(what: "account" | "delete" | "confirm" = "account"): Promise<void> {
  const profile = await current();
  if (profile === undefined) return;
  if (what === "confirm")
    return show(
      "Delete your PlaySeneca account?",
      paragraph(`You are signed in ${who(profile)}. ${WHAT_GOES}`),
      paragraph("This cannot be undone."),
      menu(
        button("Delete my account", () => void erase(profile), "primary"),
        button("Keep my account", () => void manage()),
      ),
    );
  if (what === "delete")
    return show(
      "Delete your PlaySeneca account",
      paragraph(`You are signed in ${who(profile)}. ${WHAT_GOES}`),
      paragraph(
        "First choose the same account at Google again. Nothing is deleted until you confirm after that.",
      ),
      menu(
        google(() => void start("title", profile.csrf)),
        button("Keep my account", () => void manage()),
      ),
    );
  const said = paragraph("", "small");
  said.setAttribute("role", "status");
  const signOut = async () => {
    said.textContent = "Signing out…";
    writeHint("leaving");
    const answer = await server.logout(profile.csrf);
    if (answer === "other") {
      // Somebody has signed in from another tab since: show who, and end nothing they did not see.
      writeHint("in");
      return manage();
    }
    if (answer === "unreachable") {
      said.textContent =
        "The server has not confirmed it. On a shared computer, try again before you leave.";
      return;
    }
    writeHint("out");
    show(
      "You are signed out",
      menu(element("a", { className: "button primary", href: "/" }, "Play as guest")),
    );
  };
  show(
    "Account",
    paragraph(`You are signed in ${who(profile)}.`),
    paragraph(
      `Saved in your account: ${profile.appearanceCode === null ? "no character yet" : "your character"}${profile.nickname === null ? "" : `, the nickname ${profile.nickname}`}.`,
    ),
    said,
    menu(
      element("a", { className: "button primary", href: "/" }, "Back to the game"),
      button("Sign out", () => void signOut()),
      button("Delete PlaySeneca account", () => void manage("delete")),
    ),
  );
}

function read(): void {
  const [word, from] = window.location.hash.slice(1).split(/-(?=title$|pause$)/);
  const context: Context = from === "pause" ? "pause" : "title";
  // Read once: a reload or a step back must not begin or repeat anything.
  window.history.replaceState(null, "", window.location.pathname);
  switch (word) {
    case "start":
      return void start(context);
    case "done":
      return void done(context);
    case "cancelled":
      if (context === "title") return void toGame();
      return void show(
        "Nothing was changed",
        menu(
          google(() => void start(context)),
          back(context),
        ),
      );
    case "expired":
    case "cookies":
    case "failed":
      return void stopped(word, context);
    case "other-account":
      return void otherAccount();
    case "confirm":
    case "delete":
      return void manage(word);
    default:
      return void manage();
  }
}

// Every way in from `www`, a bookmark among them, goes on where the account server answers.
const to = home();
if (to !== undefined) window.location.replace(`${to}/signin/${window.location.hash}`);
else read();
// A page that Back brings to life again may show an account that has been left since.
window.addEventListener("pageshow", ({ persisted }) => {
  if (persisted && to === undefined) void manage();
});
