import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { AccountInfo, AuthenticationResult } from "@azure/msal-node";
import { InteractionRequiredAuthError } from "@azure/msal-node";
import { createGraphAuthorization } from "./auth.ts";

const account: AccountInfo = {
  homeAccountId: "test-account",
  localAccountId: "test-account",
  environment: "login.microsoftonline.com",
  tenantId: "test-tenant",
  username: "test-user",
};

const authFixture = (browse: (url: string) => Promise<unknown>) => {
  const calls: string[] = [];
  let challenge: string | undefined;
  const granted = new Set<string>();
  const authorize = createGraphAuthorization(
    "test-app",
    {
      getAuthCodeUrl: async ({
        redirectUri,
        state,
        scopes,
        codeChallenge,
        codeChallengeMethod,
      }) => {
        calls.push("authorize");
        assert.equal(scopes.length, 1);
        calls.push(scopes[0]);
        assert.equal(codeChallengeMethod, "S256");
        challenge = codeChallenge;
        const url = new URL(redirectUri);
        assert.equal(url.hostname, "localhost");
        url.searchParams.set("state", state ?? "");
        url.searchParams.set("code", "synthetic-code");
        return url.href;
      },
      acquireTokenByCode: async ({ code, codeVerifier, scopes }) => {
        calls.push("exchange");
        assert.equal(code, "synthetic-code");
        assert.equal(
          createHash("sha256")
            .update(codeVerifier ?? "")
            .digest("base64url"),
          challenge,
        );
        for (const scope of scopes) granted.add(scope);
        return { accessToken: "initial", account } as AuthenticationResult;
      },
      acquireTokenSilent: async ({ account: current, forceRefresh, scopes }) => {
        assert.equal(current.homeAccountId, account.homeAccountId);
        calls.push(forceRefresh ? "refresh" : "silent");
        if (scopes.some((scope) => !granted.has(scope))) {
          throw new InteractionRequiredAuthError("consent_required", "Synthetic consent required");
        }
        return { accessToken: "cached", account } as AuthenticationResult;
      },
    },
    browse,
  );
  return { authorize, calls };
};

test("waits for a matching browser callback, then reuses the same account silently", async () => {
  const { authorize, calls } = authFixture(async (url) => {
    const invalid = new URL(url);
    invalid.searchParams.set("state", "invalid");
    assert.equal((await fetch(invalid)).status, 400);
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.doesNotMatch(await response.text(), /synthetic-code/);
  });
  const signal = new AbortController().signal;
  assert.deepEqual(calls, []);
  assert.equal(await authorize("Mail.ReadBasic", signal), "initial");
  assert.equal(await authorize("Mail.ReadBasic", signal), "cached");
  assert.equal(await authorize("Mail.ReadBasic", signal, true), "cached");
  assert.equal(await authorize("Calendars.ReadWrite", signal), "initial");
  assert.equal(await authorize("Mail.ReadBasic", signal), "cached");
  assert.deepEqual(calls, [
    "authorize",
    "https://graph.microsoft.com/Mail.ReadBasic",
    "exchange",
    "silent",
    "refresh",
    "silent",
    "authorize",
    "https://graph.microsoft.com/Calendars.ReadWrite",
    "exchange",
    "silent",
  ]);
});

test("cancellation before browser consent prevents code redemption", async () => {
  const controller = new AbortController();
  const { authorize, calls } = authFixture(async () => controller.abort());
  await assert.rejects(authorize("Mail.ReadBasic", controller.signal), { name: "AbortError" });
  assert.deepEqual(calls, ["authorize", "https://graph.microsoft.com/Mail.ReadBasic"]);
});
