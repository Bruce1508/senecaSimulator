/** True in the public page's build (`vite build --mode release`), false everywhere else. */
declare const __PUBLIC__: boolean;
/** The account server's origin, or "" in a build without accounts (release/site.json). */
declare const __ACCOUNTS__: string;
/** The only origin a sign-in may leave for; "" in a test build, whose provider is on this machine. */
declare const __PROVIDER__: string;
/** Whether the game offers accounts: false too where only the account's own pages are kept open. */
declare const __ACCOUNTS_ENTRY__: boolean;
declare module "*.png?inline" {
  const data: string;
  export default data;
}
