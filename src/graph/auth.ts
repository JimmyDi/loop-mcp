import type { AccountInfo, AuthenticationResult } from "@azure/msal-node";
import {
  CryptoProvider,
  InteractionRequiredAuthError,
  PublicClientApplication,
} from "@azure/msal-node";
import open from "open";
import { createGraphCache } from "./auth-cache.ts";
import { createSignInCallback } from "./browser.ts";
import type { AuthorizeGraph, GraphScope } from "./request.ts";
import { graphScopes } from "./request.ts";

const interactionTimeoutMs = 180_000;
const authScope = (scope: GraphScope) => `https://graph.microsoft.com/${scope}`;
const interactiveScopes = graphScopes.map(authScope);

type GraphAuthClient = Pick<
  PublicClientApplication,
  "acquireTokenSilent" | "getAuthCodeUrl" | "acquireTokenByCode"
> & {
  getTokenCache(): Pick<
    ReturnType<PublicClientApplication["getTokenCache"]>,
    "serialize" | "deserialize" | "getAllAccounts"
  >;
};

const hasScope = (tokenScopes: readonly string[], scope: GraphScope) =>
  tokenScopes.some((value) => {
    const normalized = value.toLowerCase();
    const name = scope.toLowerCase();
    return normalized === name || normalized === `https://graph.microsoft.com/${name}`;
  });

const signIn = async (
  client: GraphAuthClient,
  account: AccountInfo | undefined,
  signal: AbortSignal,
  openBrowser: (url: string) => Promise<unknown>,
) => {
  const interactiveSignal = AbortSignal.any([signal, AbortSignal.timeout(interactionTimeoutMs)]);
  const callback = await createSignInCallback(interactiveSignal);
  try {
    const { verifier, challenge } = await new CryptoProvider().generatePkceCodes();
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
    if (!graphScopes.every((permission) => hasScope(token.scopes, permission))) {
      throw new Error("Microsoft did not grant all requested Graph permissions.");
    }
    return token;
  } finally {
    callback.close();
  }
};

export const createGraphAuthorization = (
  clientId: string,
  createClient: () => GraphAuthClient = () =>
    new PublicClientApplication({
      auth: { clientId, authority: "https://login.microsoftonline.com/consumers" },
    }),
  openBrowser: (url: string) => Promise<unknown> = open,
  cache = createGraphCache(clientId),
): AuthorizeGraph => {
  let currentId: string | undefined;
  return async (scope, signal, forceRefresh = false) => {
    signal.throwIfAborted();
    return cache.update(signal, async (saved) => {
      // Discard any MSAL mutations if consent fails, is canceled or changes accounts.
      const client = createClient();
      const tokens = client.getTokenCache();
      if (saved !== null) tokens.deserialize(saved);
      const accounts = await tokens.getAllAccounts();
      const account = accounts[0];
      if (
        (saved !== null && accounts.length !== 1) ||
        (currentId && account && currentId !== account.homeAccountId)
      ) {
        throw new Error("Unexpected Microsoft account in the Graph cache.");
      }
      signal.throwIfAborted();
      let result: AuthenticationResult | undefined;
      if (account) {
        try {
          const silent = await client.acquireTokenSilent({
            account,
            scopes: [authScope(scope)],
            forceRefresh,
          });
          if (hasScope(silent.scopes, scope)) result = silent;
        } catch (error) {
          signal.throwIfAborted();
          if (!(error instanceof InteractionRequiredAuthError)) throw error;
        }
      }
      signal.throwIfAborted();
      result ??= await signIn(client, account, signal, openBrowser);
      const expected = currentId ?? account?.homeAccountId;
      if (!result.account || (expected && result.account.homeAccountId !== expected)) {
        throw new Error("Microsoft sign-in did not match the current account.");
      }
      currentId = result.account.homeAccountId;
      return { token: result.accessToken, cache: tokens.serialize() };
    });
  };
};
