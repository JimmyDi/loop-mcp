import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createExcelClient, registerExcelTools } from "./excel.ts";

test("Excel maps a workbook to worksheets and validates A1 ranges and update dimensions", async () => {
  const calls: unknown[][] = [];
  const value = {
    address: "Example!A1:B2",
    rowCount: 2,
    columnCount: 2,
    values: [
      [1, false],
      ["Example", ""],
    ],
  };
  const excel = createExcelClient(async (scope, path, _, options) => {
    assert.equal(scope, "Files.ReadWrite");
    calls.push([path, options?.method ?? "GET", options?.body && JSON.parse(options.body)]);
    if (path.endsWith("/worksheets")) return { value: [{ id: "sheet/1", name: "Example" }] };
    return { ...value, formulas: "omitted" };
  });
  const server = new McpServer({ name: "excel-test", version: "1" });
  const client = new Client({ name: "test-client", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  registerExcelTools(server, excel);
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const call = (name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args });
    const sheet = { workbook_id: "work+book", worksheet_id: "sheet/1" };
    const list = await call("list_excel_worksheets", { workbook_id: sheet.workbook_id });
    assert.deepEqual(list.content, [
      {
        type: "text",
        text: JSON.stringify({ worksheets: [{ id: "sheet/1", name: "Example" }], hasMore: false }),
      },
    ]);
    for (const address of ["A1:XFD1", "B2:A1", "A1:A2,B3:B4", "A1'", "XFE1", "A1048577"]) {
      assert.equal((await call("get_excel_range", { ...sheet, address })).isError, true);
    }
    assert.equal(
      (await call("update_excel_range", { ...sheet, address: "A1:B2", values: [[1, 2], [3]] }))
        .isError,
      true,
    );
    assert.equal(calls.length, 1);
    const read = await call("get_excel_range", { ...sheet, address: "a1:b2" });
    assert.deepEqual(read.content, [{ type: "text", text: JSON.stringify(value) }]);
    const values = [
      [1, false],
      ["Example", null],
    ];
    assert.equal(
      (await call("update_excel_range", { ...sheet, address: "A1:B2", values })).isError,
      undefined,
    );
    assert.deepEqual(calls, [
      ["me/drive/items/work%2Bbook/workbook/worksheets", "GET", undefined],
      [
        "me/drive/items/work%2Bbook/workbook/worksheets/sheet%2F1/range(address='A1:B2')",
        "GET",
        undefined,
      ],
      [
        "me/drive/items/work%2Bbook/workbook/worksheets/sheet%2F1/range(address='A1:B2')",
        "PATCH",
        { values },
      ],
    ]);
  } finally {
    await client.close();
    await server.close();
  }
});
