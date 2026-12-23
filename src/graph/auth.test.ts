import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { test } from "node:test";
import type { AccountInfo, AuthenticationResult } from "@azure/msal-node";
import { InteractionRequiredAuthError, PublicClientApplication } from "@azure/msal-node";
import { createGraphAuthorization } from "./auth.ts";
import { createGraphCache } from "./auth-cache.ts";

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

const authFixture = async (t: TestContext, browse: (url: string) => Promise<unknown>) => {
  const directory = await mkdtemp(join(tmpdir(), "graph-auth-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let saved: string | null = null;
  let received = account;
  const cache = () =>
    createGraphCache("test-app", directory, async () => ({
      load: async () => saved,
      save: async (value) => {
        saved = value;
      },
      delete: async () => {
        saved = null;
        return true;
      },
    }));
  const calls: string[] = [];
  let challenge: string | undefined;
  const granted = new Set<string>();
  let omitGrant = false;
  const start = () =>
    createGraphAuthorization(
      "test-app",
      () => {
        let accounts: AccountInfo[] = [];
        let generation = 0;
        return {
          getTokenCache: () => ({
            getAllAccounts: async () => accounts,
            deserialize: (value) => {
              ({ accounts, generation } = JSON.parse(value));
            },
            serialize: () => JSON.stringify({ accounts, generation }),
          }),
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
            accounts = [received];
            return {
              accessToken: "initial",
              account: received,
              scopes: approved,
            } as AuthenticationResult;
          },
          acquireTokenSilent: async ({ account: current, forceRefresh, scopes }) => {
            assert.equal(current.homeAccountId, account.homeAccountId);
            calls.push(forceRefresh ? "refresh" : "silent");
            if (forceRefresh) generation++;
            if (scopes.some((scope) => !granted.has(scope))) {
              throw new InteractionRequiredAuthError(
                "consent_required",
                "Synthetic consent required",
              );
            }
            return {
              accessToken: "cached",
              account,
              scopes: scopes.map((scope) => scope.split("/").at(-1)?.toLowerCase()),
            } as AuthenticationResult;
          },
        };
      },
      browse,
      cache(),
    );
  return {
    authorize: start(),
    start,
    logout: cache().logout,
    snapshot: () => saved,
    changeAccount: () => {
      received = { ...account, homeAccountId: "other" };
    },
    replaceCache: (accounts: AccountInfo[]) => {
      saved = JSON.stringify({ accounts });
    },
    calls,
    revoke: (scope: string) => granted.delete(scope),
    omitGrant: () => {
      omitGrant = true;
    },
  };
};

test("authorizes all Graph permissions in one browser flow and reuses them silently", async (t) => {
  const { authorize, calls } = await authFixture(t, async (url) => {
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

test("cancellation before browser consent prevents code redemption", async (t) => {
  const controller = new AbortController();
  const { authorize, calls } = await authFixture(t, async () => controller.abort());
  await assert.rejects(authorize("Mail.ReadWrite", controller.signal), { name: "AbortError" });
  assert.deepEqual(calls, ["authorize"]);
});

test("an expired consent reopens the browser and a token with only some permissions is rejected", async (t) => {
  const { authorize, calls, revoke, omitGrant } = await authFixture(t, async (url) => {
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

const browse = async (url: string) => {
  assert.equal((await fetch(url)).status, 200);
};

test("a fresh server restores sign-in and saves silent renewal across restarts", async (t) => {
  const fixture = await authFixture(t, browse);
  const signal = new AbortController().signal;
  await fixture.authorize("Mail.ReadWrite", signal);
  const first = fixture.snapshot();
  assert.ok(first);
  await fixture.start()("Mail.ReadWrite", signal, true);
  const renewed = fixture.snapshot();
  assert.notEqual(first, renewed);
  await fixture.start()("Calendars.ReadWrite", signal);
  assert.equal(fixture.snapshot(), renewed);
  await fixture.logout();
  assert.equal(fixture.snapshot(), null);
  await fixture.start()("Mail.ReadWrite", signal);
  assert.deepEqual(fixture.calls, [
    "authorize",
    "exchange",
    "refresh",
    "silent",
    "authorize",
    "exchange",
  ]);
});

test("a failed reauthorization cannot persist a different account or partial consent", async (t) => {
  const fixture = await authFixture(t, browse);
  const signal = new AbortController().signal;
  await fixture.authorize("Mail.Send", signal);
  const saved = fixture.snapshot();
  fixture.revoke(allScopes[0]);
  fixture.changeAccount();
  await assert.rejects(fixture.start()("Mail.ReadWrite", signal), /did not match/);
  assert.equal(fixture.snapshot(), saved);
  fixture.revoke(allScopes[0]);
  fixture.omitGrant();
  await assert.rejects(fixture.start()("Mail.ReadWrite", signal), /did not grant/);
  assert.equal(fixture.snapshot(), saved);
});

test("a live server never silently switches accounts or picks one from an ambiguous cache", async (t) => {
  const fixture = await authFixture(t, browse);
  const signal = new AbortController().signal;
  await fixture.authorize("Mail.ReadWrite", signal);
  const other = { ...account, homeAccountId: "other" };
  fixture.replaceCache([other]);
  await assert.rejects(fixture.authorize("Mail.Send", signal), /Unexpected Microsoft account/);
  fixture.replaceCache([account, other]);
  await assert.rejects(fixture.start()("Mail.Send", signal), /Unexpected Microsoft account/);
  assert.deepEqual(fixture.calls, ["authorize", "exchange"]);
});

test("a real MSAL cache restores the expected account before any browser interaction", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "graph-msal-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const client = new PublicClientApplication({ auth: { clientId: "test-app" } });
  const key = [account.homeAccountId, account.environment, account.tenantId].join("-");
  const saved = JSON.stringify({
    Account: {
      [key]: {
        home_account_id: account.homeAccountId,
        local_account_id: account.localAccountId,
        environment: account.environment,
        realm: account.tenantId,
        username: account.username,
        authority_type: "MSSTS",
      },
    },
  });
  const cache = createGraphCache("test-app", directory, async () => ({
    load: async () => saved,
    save: async () => assert.fail("unexpected save"),
    delete: async () => false,
  }));
  client.acquireTokenSilent = async (request) => {
    assert.equal(request.account.homeAccountId, account.homeAccountId);
    throw new Error("synthetic transport failure");
  };
  const authorize = createGraphAuthorization(
    "test-app",
    () => client,
    async () => assert.fail(),
    cache,
  );
  await assert.rejects(
    authorize("Mail.ReadWrite", new AbortController().signal),
    /synthetic transport failure/,
  );
});
