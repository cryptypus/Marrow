/** Requests and answers over a language server's input and output, as JSON-RPC. */
import { host, nextId, type ServerEvent } from "../host/bridge";

interface Message {
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

interface Handlers {
  /** Answers a request of the server. */
  request: (method: string, params: unknown) => Promise<unknown>;
  notification: (method: string, params: unknown) => void;
  log: (text: string) => void;
  exit: (code: number | null) => void;
}

export interface Program {
  program: string;
  args: string[];
  cwd: string;
}

export class ServerError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
  }
}

/** The server gave up on a question because the text changed or nobody wants the answer. */
export const isStale = (error: unknown) =>
  error instanceof ServerError && [-32800, -32801, -32802].includes(error.code);

export class Connection {
  private readonly server = nextId();
  private readonly waiting = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  private lastRequest = 0;
  private closed = false;
  /** Messages have to arrive in the order they were sent. */
  private sending: Promise<void> = Promise.resolve();

  constructor(private readonly handlers: Handlers) {}

  async start(program: Program): Promise<void> {
    await host.startServer(this.server, program, (event) => this.receive(event));
  }

  private receive(event: ServerEvent) {
    if (event.event === "log") this.handlers.log(event.text);
    else if (event.event === "exit") {
      this.closed = true;
      for (const { reject } of this.waiting.values()) reject(new Error("The server stopped."));
      this.waiting.clear();
      this.handlers.exit(event.code);
    } else this.handle(JSON.parse(event.json) as Message);
  }

  private handle({ id, method, params, result, error }: Message) {
    if (method === undefined) {
      const waiting = this.waiting.get(Number(id));
      this.waiting.delete(Number(id));
      if (error) waiting?.reject(new ServerError(error.message, error.code));
      else waiting?.resolve(result);
    } else if (id === undefined || id === null) this.handlers.notification(method, params);
    else {
      this.handlers.request(method, params).then(
        (answer) => this.send({ id, result: answer ?? null }),
        (cause: unknown) => this.send({ id, error: { code: -32603, message: String(cause) } }),
      );
    }
  }

  private send(message: Message) {
    if (this.closed) return;
    const json = JSON.stringify({ jsonrpc: "2.0", ...message });
    this.sending = this.sending
      .then(() => host.sendToServer(this.server, json))
      .catch((error: unknown) => console.warn(error));
  }

  notify(method: string, params: unknown) {
    this.send({ method, params });
  }

  request<T>(method: string, params: unknown, cancel?: AbortSignal): Promise<T> {
    if (this.closed) return Promise.reject(new Error("The server stopped."));
    if (cancel?.aborted) return Promise.reject(cancel.reason);
    this.lastRequest += 1;
    const id = this.lastRequest;
    const answer = new Promise<unknown>((resolve, reject) => {
      const abort = () => {
        if (!this.waiting.delete(id)) return;
        this.notify("$/cancelRequest", { id });
        reject(cancel?.reason);
      };
      this.waiting.set(id, {
        resolve: (value) => {
          cancel?.removeEventListener("abort", abort);
          resolve(value);
        },
        reject: (error) => {
          cancel?.removeEventListener("abort", abort);
          reject(error);
        },
      });
      cancel?.addEventListener("abort", abort, { once: true });
    });
    this.send({ id, method, params });
    return answer as Promise<T>;
  }

  /** Asks the server to end, and ends it if it does not. */
  async stop() {
    if (this.closed) return;
    const asked = this.request("shutdown", null).then(() => this.notify("exit", null));
    await Promise.race([asked, new Promise((resolve) => setTimeout(resolve, 800))]).catch(
      () => undefined,
    );
    this.closed = true;
    await host.stopServer(this.server).catch(() => undefined);
  }
}
