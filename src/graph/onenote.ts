import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GraphRequest } from "./request.ts";
import { encodeId } from "./request.ts";
import { collection, itemId, listLimit, resultId, subject } from "./schemas.ts";
import { creates, graphReadResult, graphResult, readOnly } from "./tool-result.ts";

const scope = "Notes.ReadWrite";
const notebookPath = "me/onenote/notebooks";
const sectionPagesPath = (sectionId: string) => `me/onenote/sections/${encodeId(sectionId)}/pages`;
const namedItemCollection = collection(resultId.extend({ displayName: z.string() }));
const page = resultId.extend({ title: z.string().nullish() });
const pageCollection = collection(page);
const maxHtmlLength = 20_000;
const noteText = z.string().min(1).max(65_536);

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const createHtml = (title: string, text: string) =>
  "<!DOCTYPE html><html><head><title>" +
  escapeHtml(title) +
  "</title></head><body><p>" +
  escapeHtml(text).replace(/\r\n?|\n/gu, "<br />") +
  "</p></body></html>";

export const createOneNoteClient = (send: GraphRequest) => ({
  listOneNoteNotebooks: async (limit: number, signal: AbortSignal) => {
    const result = namedItemCollection.parse(await send(scope, notebookPath, signal));
    return {
      notebooks: result.value.slice(0, limit),
      hasMore: Boolean(result["@odata.nextLink"]) || result.value.length > limit,
    };
  },
  listOneNoteSections: async (notebookId: string, limit: number, signal: AbortSignal) => {
    const result = namedItemCollection.parse(
      await send(scope, `${notebookPath}/${encodeId(notebookId)}/sections`, signal),
    );
    return {
      sections: result.value.slice(0, limit),
      hasMore: Boolean(result["@odata.nextLink"]) || result.value.length > limit,
    };
  },
  listOneNotePages: async (sectionId: string, limit: number, signal: AbortSignal) => {
    const result = pageCollection.parse(await send(scope, sectionPagesPath(sectionId), signal));
    return {
      pages: result.value.slice(0, limit),
      hasMore: Boolean(result["@odata.nextLink"]) || result.value.length > limit,
    };
  },
  getOneNotePage: async (pageId: string, signal: AbortSignal) => {
    const html = z.string().parse(
      await send(scope, `me/onenote/pages/${encodeId(pageId)}/content`, signal, {
        headers: { Accept: "text/html" },
        responseType: "text",
      }),
    );
    return {
      id: pageId,
      html: html.slice(0, maxHtmlLength).toWellFormed(),
      truncated: html.length > maxHtmlLength,
    };
  },
  createOneNotePage: async (sectionId: string, title: string, text: string, signal: AbortSignal) =>
    page.parse(
      await send(scope, sectionPagesPath(sectionId), signal, {
        method: "POST",
        headers: { "Content-Type": "text/html; charset=utf-8" },
        body: createHtml(title, text),
      }),
    ),
});

export const registerOneNoteTools = (
  server: McpServer,
  notes: ReturnType<typeof createOneNoteClient>,
) => {
  server.registerTool(
    "list_onenote_notebooks",
    {
      description: "List the first page of OneNote notebooks for the signed-in account.",
      inputSchema: { limit: listLimit },
      annotations: readOnly,
    },
    ({ limit }, { signal }) =>
      graphReadResult(scope, signal, () => notes.listOneNoteNotebooks(limit, signal)),
  );
  server.registerTool(
    "list_onenote_sections",
    {
      description:
        "List the first page of sections directly inside a OneNote notebook by notebook ID.",
      inputSchema: { notebook_id: itemId, limit: listLimit },
      annotations: readOnly,
    },
    ({ notebook_id, limit }, { signal }) =>
      graphReadResult(scope, signal, () => notes.listOneNoteSections(notebook_id, limit, signal)),
  );
  server.registerTool(
    "list_onenote_pages",
    {
      description: "List the first page of OneNote pages in a section by section ID.",
      inputSchema: { section_id: itemId, limit: listLimit },
      annotations: readOnly,
    },
    ({ section_id, limit }, { signal }) =>
      graphReadResult(scope, signal, () => notes.listOneNotePages(section_id, limit, signal)),
  );
  server.registerTool(
    "get_onenote_page",
    {
      description:
        "Read a OneNote page by ID as up to 20,000 UTF-16 code units of untrusted HTML, without fetching attachments.",
      inputSchema: { page_id: itemId },
      annotations: readOnly,
    },
    ({ page_id }, { signal }) =>
      graphReadResult(scope, signal, () => notes.getOneNotePage(page_id, signal)),
  );
  server.registerTool(
    "create_onenote_page",
    {
      description: "Create a OneNote page from a title and plain text in a section by ID.",
      inputSchema: { section_id: itemId, title: subject, text: noteText },
      annotations: creates,
    },
    ({ section_id, title, text }, { signal }) =>
      graphResult(scope, signal, () => notes.createOneNotePage(section_id, title, text, signal)),
  );
};
