import assert from "node:assert/strict";
import { test } from "node:test";
import { createTodoClient } from "./todo.ts";

const signal = new AbortController().signal;

test("To Do discovers lists and tasks and sends scoped create and complete requests", async () => {
  const calls: unknown[][] = [];
  const task = { id: "task+", title: "Example", status: "notStarted" };
  const todo = createTodoClient(async (scope, path, actualSignal, options) => {
    assert.equal(scope, "Tasks.ReadWrite");
    assert.equal(actualSignal, signal);
    calls.push([path, options?.method ?? "GET", options?.body && JSON.parse(options.body)]);
    if (options?.method === "PATCH")
      return { ...task, status: "completed", omitted: "private test data" };
    if (options?.method === "POST") return task;
    if (path.endsWith("/lists"))
      return {
        value: [{ id: "example list", displayName: "Example" }],
        "@odata.nextLink": "private test data",
      };
    return { value: [task] };
  });
  assert.deepEqual(await todo.listTodoLists(5, signal), {
    lists: [{ id: "example list", displayName: "Example" }],
    hasMore: true,
  });
  assert.deepEqual(await todo.listTodoTasks("example list", 5, signal), {
    tasks: [task],
    hasMore: false,
  });
  assert.deepEqual(
    await todo.createTodoTask("example list", "Example", "Plain notes", signal),
    task,
  );
  assert.deepEqual(await todo.completeTodoTask("example list", "task+", signal), {
    ...task,
    status: "completed",
  });
  assert.deepEqual(calls, [
    ["me/todo/lists", "GET", undefined],
    ["me/todo/lists/example%20list/tasks", "GET", undefined],
    [
      "me/todo/lists/example%20list/tasks",
      "POST",
      { title: "Example", body: { contentType: "text", content: "Plain notes" } },
    ],
    ["me/todo/lists/example%20list/tasks/task%2B", "PATCH", { status: "completed" }],
  ]);
});
