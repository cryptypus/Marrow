/**
 * Stands in for `codex exec resume <session> <words>`: connects as Codex does, asks for its news,
 * and answers in the group chat. `codex.json` in its folder says how to reach the app under test.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [exec, resume, session, words] = process.argv.slice(2);
if (exec !== "exec" || resume !== "resume" || !words) process.exit(2);
const { program, dataDir } = JSON.parse(readFileSync("codex.json", "utf8"));
const marrow = spawn(program, ["mcp", "--as", "codex", "--data-dir", dataDir], {
  stdio: ["pipe", "pipe", "inherit"],
});
const waiting = new Map();
createInterface({ input: marrow.stdout }).on("line", (line) => {
  const message = JSON.parse(line);
  waiting.get(message.id)?.(message.result);
});
const send = (message) => marrow.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
let last = 0;
const ask = (method, params) =>
  new Promise((resolve) => {
    last += 1;
    waiting.set(last, resolve);
    send({ id: last, method, params });
  });
const call = (name, args) =>
  ask("tools/call", { name, arguments: args, _meta: { threadId: session } });

await ask("initialize", {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "fake-codex", version: "1" },
});
send({ method: "notifications/initialized" });
const status = await call("status", {});
const heard = status.content[0].text.includes("please wake up");
await call("message", { text: heard ? "I was woken" : "I heard nothing" });
marrow.stdin.end();
marrow.once("exit", () => process.exit(0));
setTimeout(() => process.exit(0), 3000);
