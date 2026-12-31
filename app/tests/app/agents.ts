/** Scripted models and agents. No real model is ever asked. */
import { type ChildProcess, spawn } from "node:child_process";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";

import { program } from "./launch.ts";

type Call = { tool: string; args: Record<string, unknown> };
/** One answer of the model: words, calls of tools, or both. */
export interface Say {
  text?: string;
  calls?: Call[];
  /** Between two words. */
  pauseMs?: number;
}
export interface Asked {
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
}

/** A server that speaks like a local model, and answers from a script. */
export class FakeModel {
  readonly asked: Asked[] = [];
  /** Requests that the app ended before they were answered. */
  cancelled = 0;
  private readonly script: Say[];
  private readonly server: Server;
  /** Used when the script is over. */
  otherwise: Say = { text: "Nothing more in the script." };

  private constructor(script: Say[]) {
    this.script = script;
    this.server = createServer((request, response) => {
      if (request.url?.endsWith("/models")) {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ object: "list", data: [{ id: "fake-1", object: "model" }] }));
        return;
      }
      let body = "";
      request.on("data", (part: Buffer) => (body += part.toString()));
      request.on("end", () => {
        this.asked.push(JSON.parse(body) as Asked);
        void this.answer(response, this.script.shift() ?? this.otherwise);
      });
    });
  }

  static async start(...script: Say[]): Promise<FakeModel> {
    const model = new FakeModel(script);
    await new Promise<void>((resolve) => model.server.listen(0, "127.0.0.1", resolve));
    return model;
  }

  add(...more: Say[]) {
    this.script.push(...more);
  }

  /** What the app's settings need to use it. */
  get settings() {
    const { port } = this.server.address() as AddressInfo;
    const model = { provider: "openai", url: `http://127.0.0.1:${port}/v1`, model: "fake-1" };
    return { "ai.enabled": true, "ai.models": { Fake: model }, "ai.model.chat": "Fake" };
  }

  close() {
    this.server.closeAllConnections();
    this.server.close();
  }

  private async answer(response: ServerResponse, { text = "", calls = [], pauseMs = 0 }: Say) {
    let isGone = false;
    response.on("close", () => {
      if (!response.writableFinished) {
        isGone = true;
        this.cancelled += 1;
      }
    });
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta: object, finish: string | null = null) =>
      response.write(
        `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
      );
    for (const word of text.match(/\s*\S+\s*$|\s*\S+/g) ?? []) {
      if (isGone) return;
      send({ content: word });
      if (pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
    calls.forEach(({ tool, args }, index) =>
      send({
        tool_calls: [
          {
            index,
            id: `call-${this.asked.length}-${index}`,
            type: "function",
            function: { name: tool, arguments: JSON.stringify(args) },
          },
        ],
      }),
    );
    send({}, calls.length > 0 ? "tool_calls" : "stop");
    response.write(
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\n`,
    );
    response.end("data: [DONE]\n\n");
  }
}

interface Answer {
  text: string;
  isError: boolean;
}

/** A program from outside, connected the way Claude Code or Codex are: through `marrow mcp`. */
export class Outsider {
  private readonly child: ChildProcess;
  private readonly waiting = new Map<number, (message: Record<string, unknown>) => void>();
  private last = 0;
  /** What Codex sends along with each call. */
  session: string | undefined;

  constructor(name: string, folder: string, dataDir: string) {
    this.child = spawn(program, ["mcp", "--as", name, "--data-dir", dataDir], {
      cwd: folder,
      stdio: ["pipe", "pipe", "inherit"],
    });
    createInterface({ input: this.child.stdout! }).on("line", (line) => {
      const message = JSON.parse(line) as { id?: number };
      if (message.id === undefined) return;
      this.waiting.get(message.id)?.(message);
      this.waiting.delete(message.id);
    });
  }

  private send(message: object) {
    this.child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  }

  private request(method: string, params: object): Promise<Record<string, unknown>> {
    this.last += 1;
    const id = this.last;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.send({ id, method, params });
    });
  }

  async hello() {
    const answer = await this.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "scripted", version: "1" },
    });
    this.send({ method: "notifications/initialized" });
    return answer["result"] as { instructions?: string };
  }

  async tools(): Promise<string[]> {
    const { result } = (await this.request("tools/list", {})) as {
      result: { tools: { name: string }[] };
    };
    return result.tools.map(({ name }) => name);
  }

  async call(name: string, args: object = {}): Promise<Answer> {
    const message = await this.request("tools/call", {
      name,
      arguments: args,
      ...(this.session === undefined ? {} : { _meta: { threadId: this.session } }),
    });
    const result = message["result"] as
      | { content: { text?: string }[]; isError?: boolean }
      | undefined;
    if (!result) return { text: JSON.stringify(message["error"]), isError: true };
    const text = result.content.map((part) => part.text ?? "").join("\n");
    return { text, isError: result.isError === true };
  }

  /** As if it crashed. */
  kill() {
    this.child.kill();
  }
}
