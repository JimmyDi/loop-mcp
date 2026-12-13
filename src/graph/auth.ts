import type { AccountInfo } from "@azure/msal-node";
import {
  CryptoProvider,
  InteractionRequiredAuthError,
  PublicClientApplication,
} from "@azure/msal-node";
import open from "open";
import { createSignInCallback } from "./browser.ts";
import type { AuthorizeGraph } from "./request.ts";

const interactionTimeoutMs = 180_000;

type GraphAuthClient = Pick<
  PublicClientApplication,
  "acquireTokenSilent" | "getAuthCodeUrl" | "acquireTokenByCode"
>;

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
    const scopes = [`https://graph.microsoft.com/${scope}`];
    signal.throwIfAborted();
    if (account) {
      try {
        const token = await client.acquireTokenSilent({ account, scopes, forceRefresh });
        signal.throwIfAborted();
        return token.accessToken;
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
          scopes,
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
          scopes,
        });
        interactiveSignal.throwIfAborted();
        if (!token.account || (account && token.account.homeAccountId !== account.homeAccountId)) {
          throw new Error("Microsoft sign-in did not match the current account.");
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
