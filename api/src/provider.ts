import * as oidc from "openid-client";
import type { Config } from "./config.ts";

/** What one login keeps on the server between leaving for the provider and coming back. */
export interface Challenge {
  readonly state: string;
  readonly nonce: string;
  readonly verifier: string;
}

export const challenge = (): Challenge => ({
  state: oidc.randomState(),
  nonce: oidc.randomNonce(),
  verifier: oidc.randomPKCECodeVerifier(),
});

export interface Identity {
  readonly issuer: string;
  readonly subject: string;
  /** The verified address with its name masked, or undefined. The address itself goes no further than this file. */
  readonly hint: string | undefined;
}

/** `p•••@example.com`: enough to tell one's own accounts apart. */
export function mask(email: unknown, verified: unknown): string | undefined {
  if (typeof email !== "string" || verified !== true || email.length > 254) return undefined;
  const at = email.lastIndexOf("@");
  if (at < 1) return undefined;
  return `${[...email][0]}•••${email.slice(at)}`;
}

export class Cancelled extends Error {}

export class Provider {
  readonly #config: Config;
  #found: Promise<oidc.Configuration> | undefined;

  constructor(config: Config) {
    this.#config = config;
  }

  get #callback(): string {
    return `${this.#config.api}/v1/auth/google/callback`;
  }

  /** The provider's addresses and keys, asked for once; a failure is not kept, so the next login asks again. */
  #discover(): Promise<oidc.Configuration> {
    const { issuer, clientId, clientSecret } = this.#config.oidc;
    const execute = [oidc.enableNonRepudiationChecks];
    if (issuer.startsWith("http:")) execute.push(oidc.allowInsecureRequests);
    this.#found ??= oidc
      .discovery(
        new URL(issuer),
        clientId,
        { client_secret: clientSecret, id_token_signed_response_alg: "RS256" },
        oidc.ClientSecretPost(clientSecret),
        { execute, timeout: 8 },
      )
      .catch((error: unknown) => {
        this.#found = undefined;
        throw error;
      });
    return this.#found;
  }

  async address({ state, nonce, verifier }: Challenge): Promise<string> {
    const found = await this.#discover();
    return oidc.buildAuthorizationUrl(found, {
      redirect_uri: this.#callback,
      scope: "openid email",
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
      state,
      nonce,
      prompt: "select_account",
    }).href;
  }

  /** Who came back with `query`. The library checks state, signature, issuer, audience, expiry and nonce; its tokens are dropped here. */
  async identity(query: string, { state, nonce, verifier }: Challenge): Promise<Identity> {
    const found = await this.#discover();
    const claims = await oidc
      .authorizationCodeGrant(found, new URL(`${this.#callback}${query}`), {
        expectedState: state,
        expectedNonce: nonce,
        pkceCodeVerifier: verifier,
        idTokenExpected: true,
      })
      .then((tokens) => tokens.claims())
      .catch((error: unknown) => {
        if (error instanceof oidc.AuthorizationResponseError && error.error === "access_denied")
          throw new Cancelled();
        throw error;
      });
    if (claims === undefined || claims.sub === "") throw new Error("no identity in the response");
    return {
      issuer: this.#config.oidc.issuer,
      subject: claims.sub,
      hint: mask(claims.email, claims.email_verified),
    };
  }
}
