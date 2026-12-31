/** Starts a debugger as a program of its own, in place of Marrow's Rust side. */
import { spawn } from "node:child_process";

import type { Transport } from "../src/debug/connection";

export function transportTo(
  program: string,
  args: string[],
  env: Record<string, string> = {},
): Transport {
  const child = spawn(program, args, { env: { ...process.env, ...env }, windowsHide: true });
  return {
    open: (listen) => {
      let read = Buffer.alloc(0);
      child.stdout.on("data", (chunk: Buffer) => {
        read = Buffer.concat([read, chunk]);
        for (;;) {
          const head = read.indexOf("\r\n\r\n");
          if (head < 0) return;
          const size = /content-length: (\d+)/i.exec(read.subarray(0, head).toString())?.[1];
          const end = head + 4 + Number(size);
          if (read.length < end) return;
          listen({ event: "message", json: read.subarray(head + 4, end).toString() });
          read = read.subarray(end);
        }
      });
      child.stderr.on("data", (text: Buffer) => listen({ event: "log", text: text.toString() }));
      child.on("exit", (code) => listen({ event: "exit", code }));
      return new Promise((resolve, reject) => {
        child.once("spawn", () => resolve());
        child.once("error", reject);
      });
    },
    send: async (json) => {
      child.stdin.write(`Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
    },
    close: async () => {
      child.kill();
    },
  };
}
