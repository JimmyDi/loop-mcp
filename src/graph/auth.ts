import type { AccountInfo } from "@azure/msal-node";
import {
  CryptoProvider,
  InteractionRequiredAuthError,
  PublicClientApplication,
} from "@azure/msal-node";
import open from "open";
import { createSignInCallback } from "./browser.ts";
import type { AuthorizeGraph, GraphScope } from "./request.ts";
import { graphScopes } from "./request.ts";

const interactionTimeoutMs = 180_000;
const authScope = (scope: GraphScope) => `https://graph.microsoft.com/${scope}`;
const interactiveScopes = graphScopes.map(authScope);

type GraphAuthClient = Pick<
  PublicClientApplication,
  "acquireTokenSilent" | "getAuthCodeUrl" | "acquireTokenByCode"
>;

const hasScope = (tokenScopes: readonly string[], scope: GraphScope) =>
  tokenScopes.some((value) => {
    const normalized = value.toLowerCase();
    const name = scope.toLowerCase();
    return normalized === name || normalized === `https://graph.microsoft.com/${name}`;
  });

export const createGraphAuthorization = (
  clientId: string,
  client: GraphAuthClient = new PublicClientApplication({
    auth: { clientId, authority: "https://login.microsoftonline.com/consumers" },
  }),
  openBrowser: (url: string) => Promise<unknown> = open,
): AuthorizeGraph => {
  const crypto = new CryptoProvider();
  let account: AccountInfo | undefined;
  let signingIn = false;

  return async (scope, signal, forceRefresh = false) => {
    signal.throwIfAborted();
    if (account) {
      try {
        const token = await client.acquireTokenSilent({
          account,
          scopes: [authScope(scope)],
          forceRefresh,
        });
        signal.throwIfAborted();
        if (hasScope(token.scopes, scope)) return token.accessToken;
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof InteractionRequiredAuthError)) throw error;
      }
    }
    if (signingIn) throw new Error("Microsoft sign-in is already in progress.");
    signingIn = true;
    try {
      const interactiveSignal = AbortSignal.any([
        signal,
        AbortSignal.timeout(interactionTimeoutMs),
      ]);
      const callback = await createSignInCallback(interactiveSignal);
      try {
        const { verifier, challenge } = await crypto.generatePkceCodes();
        const url = await client.getAuthCodeUrl({
          scopes: interactiveScopes,
          redirectUri: callback.redirectUri,
          state: callback.state,
          codeChallenge: challenge,
          codeChallengeMethod: "S256",
          ...(account ? { loginHint: account.username } : { prompt: "select_account" }),
        });
        interactiveSignal.throwIfAborted();
        await openBrowser(url);
        const code = await callback.code;
        interactiveSignal.throwIfAborted();
        const token = await client.acquireTokenByCode({
          code,
          codeVerifier: verifier,
          redirectUri: callback.redirectUri,
          scopes: interactiveScopes,
        });
        interactiveSignal.throwIfAborted();
        if (!token.account || (account && token.account.homeAccountId !== account.homeAccountId)) {
          throw new Error("Microsoft sign-in did not match the current account.");
        }
        if (!graphScopes.every((permission) => hasScope(token.scopes, permission))) {
          throw new Error("Microsoft did not grant all requested Graph permissions.");
        }
        account = token.account;
        return token.accessToken;
      } finally {
        callback.close();
      }
    } finally {
      signingIn = false;
    }
  };
};
