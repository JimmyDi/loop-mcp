import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { AccountInfo, AuthenticationResult } from "@azure/msal-node";
import { createMailAuthorization } from "./auth.ts";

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
  const authorize = createMailAuthorization(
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
        assert.deepEqual(scopes, ["https://graph.microsoft.com/Mail.ReadBasic"]);
        assert.equal(codeChallengeMethod, "S256");
        challenge = codeChallenge;
        const url = new URL(redirectUri);
        assert.equal(url.hostname, "localhost");
        url.searchParams.set("state", state ?? "");
        url.searchParams.set("code", "synthetic-code");
        return url.href;
      },
      acquireTokenByCode: async ({ code, codeVerifier }) => {
        calls.push("exchange");
        assert.equal(code, "synthetic-code");
        assert.equal(
          createHash("sha256")
            .update(codeVerifier ?? "")
            .digest("base64url"),
          challenge,
        );
        return { accessToken: "initial", account } as AuthenticationResult;
      },
      acquireTokenSilent: async ({ account: current, forceRefresh }) => {
        assert.equal(current.homeAccountId, account.homeAccountId);
        calls.push(forceRefresh ? "refresh" : "silent");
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
  assert.equal(await authorize(signal), "initial");
  assert.equal(await authorize(signal), "cached");
  assert.equal(await authorize(signal, true), "cached");
  assert.deepEqual(calls, ["authorize", "exchange", "silent", "refresh"]);
});

test("cancellation before browser consent prevents code redemption", async () => {
  const controller = new AbortController();
  const { authorize, calls } = authFixture(async () => controller.abort());
  await assert.rejects(authorize(controller.signal), { name: "AbortError" });
  assert.deepEqual(calls, ["authorize"]);
});
