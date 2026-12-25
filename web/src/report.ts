/** 1 MB = 1,000,000 bytes, with one decimal. */
export const formatBytes = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`;

/** What marks a browser in its user agent, before the browsers it also claims to be. */
const BROWSERS = [
  ["Edg/", "Edge"],
  ["OPR/", "Opera"],
  ["Firefox/", "Firefox"],
  ["Chrome/", "Chrome"],
  ["Version/", "Safari"],
] as const;
const SYSTEMS = [
  ["iPhone", "iOS"],
  ["iPad", "iPadOS"],
  ["Android", "Android"],
  ["CrOS", "ChromeOS"],
  ["Windows", "Windows"],
  ["Mac OS X", "macOS"],
  ["Linux", "Linux"],
] as const;

/** The browser's name and major version and the system's name: enough to look for a bug, too little to tell people apart. */
export function coarse(agent: string): string {
  const [mark, name] = BROWSERS.find(([m]) => agent.includes(m)) ?? ["", "Unknown browser"];
  const major = Number.parseInt(agent.slice(agent.indexOf(mark) + mark.length), 10);
  const system = SYSTEMS.find(([m]) => agent.includes(m))?.[1] ?? "an unknown system";
  return `${name}${mark === "" || Number.isNaN(major) ? "" : ` ${major}`} on ${system}`;
}

/** A bug report to paste wherever the visitor likes: the page sends nothing. */
export const report = (build: string, agent: string, failure: string | undefined): string =>
  [
    "Seneca Simulator bug report",
    `Version: ${build}`,
    `Browser: ${coarse(agent)}`,
    ...(failure === undefined ? [] : [`Message: ${failure}`]),
    "What I did: ",
    "What I expected: ",
    "What happened: ",
  ].join("\n");
