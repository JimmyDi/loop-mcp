import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GraphRequest } from "./request.ts";
import { encodeId, jsonHeaders } from "./request.ts";
import { collection, itemId, listLimit, resultId } from "./schemas.ts";
import { graphReadResult, graphResult, modifies, readOnly } from "./tool-result.ts";

const scope = "Files.ReadWrite";
const maxCells = 1_000;
const maxRows = 1_048_576;
const maxColumns = 16_384;
const cellAddress = /^[$]?([A-Z]{1,3})[$]?([1-9][0-9]{0,6})$/u;
const cell = z.union([z.string().max(32_767), z.number(), z.boolean(), z.null()]);
const worksheets = collection(resultId.extend({ name: z.string() }));
const rangeResult = z.object({
  address: z.string(),
  rowCount: z.number(),
  columnCount: z.number(),
  values: z.array(z.array(cell)),
});
type Cell = z.infer<typeof cell>;

const parseCell = (position: string) => {
  const match = cellAddress.exec(position);
  if (!match) return;
  const [, columnName, rowName] = match;
  let column = 0;
  for (const letter of columnName) column = column * 26 + letter.charCodeAt(0) - 64;
  const row = Number(rowName);
  if (column <= maxColumns && row <= maxRows) return { column, row };
};

const rangeDimensions = (address: string) => {
  const [start, end = start, extra] = address.split(":");
  if (extra !== undefined) return;
  const first = parseCell(start);
  const last = parseCell(end);
  if (!first || !last) return;
  const rows = last.row - first.row + 1;
  const columns = last.column - first.column + 1;
  if (rows > 0 && columns > 0 && rows * columns <= maxCells) return { rows, columns };
};

const rangeAddress = z
  .string()
  .trim()
  .toUpperCase()
  .max(27)
  .refine(
    (value) => rangeDimensions(value) !== undefined,
    "Provide one A1 cell or rectangular range of at most 1,000 cells within the worksheet.",
  );
const rangeInput = z.object({ workbook_id: itemId, worksheet_id: itemId, address: rangeAddress });
const rangeUpdate = rangeInput
  .extend({ values: z.array(z.array(cell).min(1).max(maxCells)).min(1).max(maxCells) })
  .refine(
    ({ address, values }) => {
      const size = rangeDimensions(address);
      return (
        size !== undefined &&
        values.length === size.rows &&
        values.every((row) => row.length === size.columns)
      );
    },
    {
      message:
        "Each values row must match the selected range width and the number of rows must match its height.",
      path: ["values"],
    },
  );

const workbookPath = (workbookId: string) =>
  `me/drive/items/${encodeId(workbookId)}/workbook/worksheets`;
const rangePath = (workbookId: string, worksheetId: string, address: string) =>
  `${workbookPath(workbookId)}/${encodeId(worksheetId)}/range(address='${rangeAddress.parse(address)}')`;

export const createExcelClient = (send: GraphRequest) => ({
  listExcelWorksheets: async (workbookId: string, limit: number, signal: AbortSignal) => {
    const page = worksheets.parse(await send(scope, workbookPath(workbookId), signal));
    return {
      worksheets: page.value.slice(0, limit),
      hasMore: Boolean(page["@odata.nextLink"]) || page.value.length > limit,
    };
  },
  getExcelRange: async (
    workbookId: string,
    worksheetId: string,
    address: string,
    signal: AbortSignal,
  ) => rangeResult.parse(await send(scope, rangePath(workbookId, worksheetId, address), signal)),
  updateExcelRange: async (
    workbookId: string,
    worksheetId: string,
    address: string,
    values: Cell[][],
    signal: AbortSignal,
  ) =>
    rangeResult.parse(
      await send(scope, rangePath(workbookId, worksheetId, address), signal, {
        method: "PATCH",
        headers: jsonHeaders,
        body: JSON.stringify({ values }),
      }),
    ),
});

export const registerExcelTools = (
  server: McpServer,
  excel: ReturnType<typeof createExcelClient>,
) => {
  server.registerTool(
    "list_excel_worksheets",
    {
      description:
        "List the first page of worksheets in an Excel workbook by its OneDrive item ID.",
      inputSchema: { workbook_id: itemId, limit: listLimit },
      annotations: readOnly,
    },
    ({ workbook_id, limit }, { signal }) =>
      graphReadResult(scope, signal, () => excel.listExcelWorksheets(workbook_id, limit, signal)),
  );
  server.registerTool(
    "get_excel_range",
    {
      description:
        "Read values in an A1 cell or rectangular range of up to 1,000 cells in an Excel worksheet.",
      inputSchema: rangeInput,
      annotations: readOnly,
    },
    ({ workbook_id, worksheet_id, address }, { signal }) =>
      graphReadResult(scope, signal, () =>
        excel.getExcelRange(workbook_id, worksheet_id, address, signal),
      ),
  );
  server.registerTool(
    "update_excel_range",
    {
      description:
        "Update Excel cell values in an exact A1 range. Supply a matching rectangular matrix. Null cells leave existing values intact.",
      inputSchema: rangeUpdate,
      annotations: modifies,
    },
    ({ workbook_id, worksheet_id, address, values }, { signal }) =>
      graphResult(scope, signal, () =>
        excel.updateExcelRange(workbook_id, worksheet_id, address, values, signal),
      ),
  );
};
