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

const allScopes = [
  "https://graph.microsoft.com/Mail.ReadWrite",
  "https://graph.microsoft.com/Mail.Send",
  "https://graph.microsoft.com/Calendars.ReadWrite",
  "https://graph.microsoft.com/Files.ReadWrite",
  "https://graph.microsoft.com/Files.ReadWrite.All",
  "https://graph.microsoft.com/Tasks.ReadWrite",
  "https://graph.microsoft.com/Contacts.ReadWrite",
  "https://graph.microsoft.com/Notes.ReadWrite",
];

const authFixture = (browse: (url: string) => Promise<unknown>) => {
  const calls: string[] = [];
  let challenge: string | undefined;
  const granted = new Set<string>();
  let omitGrant = false;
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
        assert.deepEqual(scopes, allScopes);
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
        assert.deepEqual(scopes, allScopes);
        assert.equal(code, "synthetic-code");
        assert.equal(
          createHash("sha256")
            .update(codeVerifier ?? "")
            .digest("base64url"),
          challenge,
        );
        const approved = omitGrant ? scopes.slice(0, -1) : scopes;
        for (const scope of approved) granted.add(scope);
        return { accessToken: "initial", account, scopes: approved } as AuthenticationResult;
      },
      acquireTokenSilent: async ({ account: current, forceRefresh, scopes }) => {
        assert.equal(current.homeAccountId, account.homeAccountId);
        calls.push(forceRefresh ? "refresh" : "silent");
        if (scopes.some((scope) => !granted.has(scope))) {
          throw new InteractionRequiredAuthError("consent_required", "Synthetic consent required");
        }
        return {
          accessToken: "cached",
          account,
          scopes: scopes.map((scope) => scope.split("/").at(-1)?.toLowerCase()),
        } as AuthenticationResult;
      },
    },
    browse,
  );
  return {
    authorize,
    calls,
    revoke: (scope: string) => granted.delete(scope),
    omitGrant: () => {
      omitGrant = true;
    },
  };
};

test("authorizes all Graph permissions in one browser flow and reuses them silently", async () => {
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
  assert.equal(await authorize("Mail.ReadWrite", signal), "initial");
  assert.equal(await authorize("Mail.Send", signal), "cached");
  assert.equal(await authorize("Calendars.ReadWrite", signal), "cached");
  assert.equal(await authorize("Files.ReadWrite", signal), "cached");
  assert.equal(await authorize("Files.ReadWrite.All", signal), "cached");
  assert.equal(await authorize("Tasks.ReadWrite", signal), "cached");
  assert.equal(await authorize("Contacts.ReadWrite", signal), "cached");
  assert.equal(await authorize("Notes.ReadWrite", signal), "cached");
  assert.equal(await authorize("Mail.ReadWrite", signal, true), "cached");
  assert.deepEqual(calls, ["authorize", "exchange", ...Array(7).fill("silent"), "refresh"]);
});

test("cancellation before browser consent prevents code redemption", async () => {
  const controller = new AbortController();
  const { authorize, calls } = authFixture(async () => controller.abort());
  await assert.rejects(authorize("Mail.ReadWrite", controller.signal), { name: "AbortError" });
  assert.deepEqual(calls, ["authorize"]);
});

test("an expired consent reopens the browser and a token with only some permissions is rejected", async () => {
  const { authorize, calls, revoke, omitGrant } = authFixture(async (url) => {
    assert.equal((await fetch(url)).status, 200);
  });
  const signal = new AbortController().signal;
  await authorize("Mail.ReadWrite", signal);
  revoke("https://graph.microsoft.com/Mail.ReadWrite");
  await authorize("Mail.ReadWrite", signal);
  assert.deepEqual(calls.slice(-3), ["silent", "authorize", "exchange"]);
  revoke("https://graph.microsoft.com/Mail.ReadWrite");
  omitGrant();
  await assert.rejects(authorize("Mail.ReadWrite", signal), /did not grant all/);
  assert.deepEqual(calls.slice(-3), ["silent", "authorize", "exchange"]);
});
