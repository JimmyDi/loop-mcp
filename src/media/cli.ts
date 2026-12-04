#!/usr/bin/env node
const args = process.argv.slice(2);

if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
  console.log("loop-mcp-media is reserved for the upcoming Media MCP server.");
} else {
  console.error("The Media MCP server is not implemented yet.");
  process.exitCode = 1;
}
