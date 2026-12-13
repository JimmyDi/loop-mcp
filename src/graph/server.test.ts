import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createGraphClient } from "./client.ts";
import { createGraphServer } from "./server.ts";

test("calendar MCP tools accept minute precision and send Graph a complete time range", async () => {
  const requests: { url: URL; body?: BodyInit | null }[] = [];
  const graph = createGraphClient(
    async (scope) => {
      assert.equal(scope, "Calendars.ReadWrite");
      return "synthetic";
    },
    async (input, request) => {
      requests.push({ url: new URL(String(input)), body: request?.body });
      return request?.method === "GET"
        ? Response.json({ value: [] })
        : Response.json({ id: "event" });
    },
  );
  const client = new Client({ name: "graph-test", version: "1" });
  const server = createGraphServer(graph);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const start = "2027-01-01T08:00+08:00";
    const end = "2027-01-02T00:00Z";
    for (const [name, args] of [
      ["list_calendar_events", { start, end }],
      ["create_calendar_event", { subject: "Example", time: { start, end } }],
      ["update_calendar_event", { event_id: "event", time: { start, end } }],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError, undefined);
    }
    assert.equal(requests[0].url.searchParams.get("startDateTime"), "2027-01-01T00:00:00.000Z");
    assert.equal(requests[0].url.searchParams.get("endDateTime"), "2027-01-02T00:00:00.000Z");
    for (const { body } of requests.slice(1)) {
      assert.deepEqual(JSON.parse(String(body)).start, {
        dateTime: "2027-01-01T00:00:00.000",
        timeZone: "UTC",
      });
    }
    const noOffset = await client.callTool({
      name: "list_calendar_events",
      arguments: { start: "2027-01-01T08:00", end },
    });
    assert.equal(noOffset.isError, true);
    assert.equal(requests.length, 3);
  } finally {
    await client.close();
    await server.close();
  }
});

test("draft failures distinguish local sign-in and Graph authorization rejection without leaking diagnostics", async () => {
  let allowSignIn = false;
  let calls = 0;
  const graph = createGraphClient(
    async () => {
      if (!allowSignIn) throw new Error("Synthetic private diagnostic");
      return "synthetic";
    },
    async () => {
      calls++;
      return new Response("Synthetic private diagnostic", { status: 403 });
    },
  );
  const client = new Client({ name: "graph-test", version: "1" });
  const server = createGraphServer(graph);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const callDraft = () =>
      client.callTool({ name: "create_mail_draft", arguments: { subject: "Example" } });
    const localFailure = await callDraft();
    assert.equal(localFailure.isError, true);
    assert.deepEqual(localFailure.structuredContent, {
      error: { code: "graph_authorization_failed", stage: "authorization" },
    });
    assert.equal(calls, 0);
    allowSignIn = true;
    const graphFailure = await callDraft();
    assert.equal(graphFailure.isError, true);
    assert.deepEqual(graphFailure.structuredContent, {
      error: { code: "graph_access_rejected", stage: "request" },
    });
    assert.doesNotMatch(JSON.stringify([localFailure, graphFailure]), /private diagnostic/);
    assert.equal(calls, 1);
  } finally {
    await client.close();
    await server.close();
  }
});

test("OneDrive read failures report safe HTTP or response-validation codes", async () => {
  let invalidResponse = false;
  const graph = createGraphClient(
    async () => "synthetic",
    async () =>
      invalidResponse
        ? Response.json({ synthetic: "Private test data" })
        : new Response("Private test data", { status: 404 }),
  );
  const client = new Client({ name: "graph-test", version: "1" });
  const server = createGraphServer(graph);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const callList = () => client.callTool({ name: "list_onedrive_files", arguments: {} });
    const rejected = await callList();
    assert.equal(rejected.isError, true);
    assert.deepEqual(rejected.structuredContent, {
      error: { code: "graph_read_http_error", stage: "request", status: 404 },
    });
    invalidResponse = true;
    const malformed = await callList();
    assert.equal(malformed.isError, true);
    assert.deepEqual(malformed.structuredContent, {
      error: { code: "graph_read_invalid_response", stage: "response" },
    });
    assert.doesNotMatch(JSON.stringify([rejected, malformed]), /Private test data/);
  } finally {
    await client.close();
    await server.close();
  }
});

test("sending an Outlook draft uses Mail.Send once and accepts an empty HTTP 202 response", async () => {
  let status = 202;
  let requests = 0;
  const graph = createGraphClient(
    async (scope, _, refresh) => {
      assert.equal(scope, "Mail.Send");
      assert.equal(refresh, false);
      return "synthetic";
    },
    async (input, request) => {
      requests++;
      assert.equal(new URL(String(input)).pathname, "/v1.0/me/messages/draft%2B%2F%3D/send");
      assert.equal(request?.method, "POST");
      assert.equal(request?.body, undefined);
      return new Response(null, { status });
    },
  );
  const client = new Client({ name: "graph-test", version: "1" });
  const server = createGraphServer(graph);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const sendTool = (await client.listTools()).tools.find(
      ({ name }) => name === "send_mail_draft",
    );
    assert.equal(sendTool?.annotations?.destructiveHint, true);
    assert.equal(sendTool.annotations.idempotentHint, false);
    const send = () =>
      client.callTool({ name: "send_mail_draft", arguments: { message_id: "draft+/=" } });
    const result = await send();
    assert.deepEqual(result.content, [
      { type: "text", text: JSON.stringify({ id: "draft+/=", status: "accepted" }) },
    ]);
    status = 401;
    const rejected = await send();
    assert.equal(rejected.isError, true);
    assert.equal(requests, 2);
  } finally {
    await client.close();
    await server.close();
  }
});
