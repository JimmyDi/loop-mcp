import assert from "node:assert/strict";
import { test } from "node:test";
import { createContactsClient } from "./contacts.ts";

const signal = new AbortController().signal;

test("Outlook contacts project names and addresses and distinguish omitted and cleared address fields", async () => {
  const calls: unknown[][] = [];
  const address = "contact@example.invalid";
  const entry = { id: "contact/1", displayName: "Example", emailAddresses: [{ address }] };
  const contacts = createContactsClient(async (scope, path, actualSignal, options) => {
    assert.equal(scope, "Contacts.ReadWrite");
    assert.equal(actualSignal, signal);
    const body = options?.body && JSON.parse(options.body);
    calls.push([path, options?.method ?? "GET", body]);
    if (options?.method) return { ...entry, other: "private test data" };
    assert.equal(options?.params?.$top, "1");
    return { value: [{ ...entry, other: "private test data" }, { id: "other" }] };
  });
  assert.deepEqual(await contacts.listOutlookContacts(1, signal), {
    contacts: [entry],
    hasMore: true,
  });
  assert.deepEqual(
    await contacts.createOutlookContact({ given_name: "Example", emails: [address] }, signal),
    entry,
  );
  await contacts.updateOutlookContact("contact/1", { surname: "Updated" }, signal);
  await contacts.updateOutlookContact("contact/1", { emails: [] }, signal);
  assert.deepEqual(calls, [
    ["me/contacts", "GET", undefined],
    ["me/contacts", "POST", { givenName: "Example", emailAddresses: [{ address }] }],
    ["me/contacts/contact%2F1", "PATCH", { surname: "Updated" }],
    ["me/contacts/contact%2F1", "PATCH", { emailAddresses: [] }],
  ]);
});
