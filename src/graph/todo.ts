import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GraphRequest } from "./request.ts";
import { encodeId, jsonHeaders } from "./request.ts";
import { collection, itemId, listLimit, resultId, subject } from "./schemas.ts";
import { creates, graphReadResult, graphResult, modifies, readOnly } from "./tool-result.ts";

const scope = "Tasks.ReadWrite";
const listsPath = "me/todo/lists";
const tasksPath = (listId: string) => `${listsPath}/${encodeId(listId)}/tasks`;
const listCollection = collection(resultId.extend({ displayName: z.string() }));
const task = resultId.extend({ title: z.string(), status: z.string() });
const taskCollection = collection(task);
const taskNotes = z.string().max(12_000);

export const createTodoClient = (send: GraphRequest) => ({
  listTodoLists: async (limit: number, signal: AbortSignal) => {
    const page = listCollection.parse(await send(scope, listsPath, signal));
    return {
      lists: page.value.slice(0, limit),
      hasMore: Boolean(page["@odata.nextLink"]) || page.value.length > limit,
    };
  },
  listTodoTasks: async (listId: string, limit: number, signal: AbortSignal) => {
    const page = taskCollection.parse(await send(scope, tasksPath(listId), signal));
    return {
      tasks: page.value.slice(0, limit),
      hasMore: Boolean(page["@odata.nextLink"]) || page.value.length > limit,
    };
  },
  createTodoTask: async (
    listId: string,
    title: string,
    notes: string | undefined,
    signal: AbortSignal,
  ) =>
    task.parse(
      await send(scope, tasksPath(listId), signal, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({
          title,
          body: notes === undefined ? undefined : { contentType: "text", content: notes },
        }),
      }),
    ),
  completeTodoTask: async (listId: string, taskId: string, signal: AbortSignal) =>
    task.extend({ status: z.literal("completed") }).parse(
      await send(scope, `${tasksPath(listId)}/${encodeId(taskId)}`, signal, {
        method: "PATCH",
        headers: jsonHeaders,
        body: JSON.stringify({ status: "completed" }),
      }),
    ),
});

export const registerTodoTools = (server: McpServer, todo: ReturnType<typeof createTodoClient>) => {
  server.registerTool(
    "list_todo_lists",
    {
      description: "List the first page of Microsoft To Do lists and their IDs.",
      inputSchema: { limit: listLimit },
      annotations: readOnly,
    },
    ({ limit }, { signal }) =>
      graphReadResult(scope, signal, () => todo.listTodoLists(limit, signal)),
  );
  server.registerTool(
    "list_todo_tasks",
    {
      description: "List the first page of tasks in a Microsoft To Do list by list ID.",
      inputSchema: { list_id: itemId, limit: listLimit },
      annotations: readOnly,
    },
    ({ list_id, limit }, { signal }) =>
      graphReadResult(scope, signal, () => todo.listTodoTasks(list_id, limit, signal)),
  );
  server.registerTool(
    "create_todo_task",
    {
      description: "Create a Microsoft To Do task in a list by ID, with optional plain-text notes.",
      inputSchema: { list_id: itemId, title: subject, notes: taskNotes.optional() },
      annotations: creates,
    },
    ({ list_id, title, notes }, { signal }) =>
      graphResult(scope, signal, () => todo.createTodoTask(list_id, title, notes, signal)),
  );
  server.registerTool(
    "complete_todo_task",
    {
      description: "Mark a Microsoft To Do task complete using its list ID and task ID.",
      inputSchema: { list_id: itemId, task_id: itemId },
      annotations: modifies,
    },
    ({ list_id, task_id }, { signal }) =>
      graphResult(scope, signal, () => todo.completeTodoTask(list_id, task_id, signal)),
  );
};
