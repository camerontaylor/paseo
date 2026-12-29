import { spawn } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import { connect, createServer as createSocketServer, type Socket } from "node:net";
import { mkdir, symlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { createTempDir, removeTempDir } from "../test-utils/temp-dir.js";
import { expect, test, vi } from "vitest";

// Explicit executable provenance is required: no accidental shared-daemon access.
// Released v0.99.1004+fork.p199 lacks the Stop fix; CI builds source 39fb7620589835d0c7f1a47653ab74f594b56eaa.
const binary = process.env.JCODE_E2E_BINARY;

test("jcode shares import, prompts, steering and Stop with an independent native peer", async () => {
  if (!binary || !path.isAbsolute(binary))
    throw new Error(
      "Set JCODE_E2E_BINARY to an absolute, pinned jcode executable (CI uses 39fb762)",
    );
  const root = await createTempDir("paseo-jcode-shared-");
  const socketPath = path.join(root, "jcode.sock");
  const relayPath = path.join(root, "acp.sock");
  const nativeWire: NativeFrame[] = [];
  const relaySockets = new Set<Socket>();
  const relayErrors: { connection: number; error: string }[] = [];
  let shuttingDown = false;
  let connectionSequence = 0;
  const relay = createSocketServer((adapter) => {
    const daemon = connect(socketPath);
    const connection = ++connectionSequence;
    let failed = false;
    const onError = (error: Error) => {
      if (!failed && !shuttingDown) relayErrors.push({ connection, error: error.message });
      failed = true;
      adapter.destroy();
      daemon.destroy();
    };
    for (const [socket, direction] of [
      [adapter, "request"],
      [daemon, "response"],
    ] as const) {
      relaySockets.add(socket);
      const lines = createInterface({ input: socket });
      socket.once("close", () => {
        relaySockets.delete(socket);
        lines.close();
      });
      socket.on("error", onError);
      // Readline forwards input errors through its own emitter, even with a socket handler.
      lines.on("error", onError);
      lines.on("line", (raw) => {
        const message = JSON.parse(raw) as Record<string, unknown>;
        nativeWire.push({
          at: performance.now(),
          connection,
          direction,
          message,
          raw,
          // Request/Ack top-level IDs are u64: do not correlate their rounded JS numbers.
          id:
            message.type === "ack" || message.type === "soft_interrupt"
              ? /"id"\s*:\s*(\d+)/.exec(raw)?.[1]
              : undefined,
        });
      });
    }
    adapter.pipe(daemon);
    daemon.pipe(adapter);
  });
  const pending: ServerResponse[] = [];
  const requests: Array<{ messages?: Array<{ role: string; content: unknown }> }> = [];
  const model = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.url?.endsWith("/models")) {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ data: [{ id: "gpt-5.2", object: "model" }] }));
      return;
    }
    const completion = JSON.parse(body);
    // jcode also asks for background session summaries when an attachment closes.
    // Tool-free summary completions must not consume a foreground response gate.
    if (!completion.tools?.length) {
      if (completion.stream === true) {
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.end(
          `data: ${JSON.stringify({ id: "auxiliary-e2e", choices: [{ index: 0, delta: { content: "E2E session" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
        );
        return;
      }
      response.setHeader("Content-Type", "application/json");
      response.end(
        JSON.stringify({
          id: "auxiliary-e2e",
          object: "chat.completion",
          model: "gpt-5.2",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "E2E session" },
              finish_reason: "stop",
            },
          ],
        }),
      );
      return;
    }
    requests.push(completion);
    pending.push(response);
  });
  await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
  const address = model.address();
  if (!address || typeof address === "string") throw new Error("Missing fake model port");
  const env = {
    ...process.env,
    JCODE_NO_TELEMETRY: "1",
    JCODE_HOME: path.join(root, "home"),
    JCODE_RUNTIME_DIR: root,
    JCODE_OPENAI_COMPAT_API_BASE: `http://127.0.0.1:${address.port}/v1`,
    JCODE_OPENAI_COMPAT_DEFAULT_MODEL: "gpt-5.2",
    OPENAI_COMPAT_API_KEY: "isolated-test-key",
  };
  const logs: string[] = [];
  const child = spawn(
    binary,
    ["--socket", socketPath, "--provider", "openai-compatible", "--model", "gpt-5.2", "serve"],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stdout.on("data", (data) => logs.push(String(data)));
  child.stderr.on("data", (data) => logs.push(String(data)));
  let paseo: Awaited<ReturnType<typeof createTestPaseoDaemon>> | undefined;
  let client: DaemonClient | undefined;
  let peer: Socket | undefined;
  let unsubscribeState: (() => void) | undefined;
  let watchedIdentity: unknown;
  const prematureIdle: Array<{ at: number; lifecycle: string }> = [];
  const events: Array<Record<string, unknown>> = [];
  const matchesIdentity = (event: Record<string, unknown>, identity: unknown) =>
    JSON.stringify(event.identity) === JSON.stringify(identity);
  const nativeEnds = (identity: unknown) =>
    nativeWire.filter(
      ({ direction, message }) =>
        direction === "response" &&
        message.type === "turn_event" &&
        message.end === "completed" &&
        matchesIdentity(message, identity),
    );
  const peerTurn = async (text: string) => {
    await expect
      .poll(
        () => events.find((event) => event.type === "turn_started" && event.user_content === text),
        { timeout: 15_000 },
      )
      .toMatchObject({
        identity: { runtime_generation: expect.any(String), turn_id: expect.any(Number) },
      });
    return events.find((event) => event.type === "turn_started" && event.user_content === text)!
      .identity;
  };
  const waitForQueuedSteer = async (text: string, identity: unknown) => {
    await expect
      .poll(
        () => {
          const request = nativeWire.find(
            ({ direction, message }) =>
              direction === "request" &&
              message.type === "soft_interrupt" &&
              message.content === text,
          );
          if (!request?.id) return 0;
          // 39fb sends a receipt Ack before dispatch and another after queue insertion.
          // Only the second confirms the safe-point work is queued; neither means injected.
          return nativeWire.filter(
            (frame) =>
              frame.connection === request.connection &&
              frame.direction === "response" &&
              frame.message.type === "ack" &&
              frame.id === request.id,
          ).length;
        },
        { timeout: 15_000 },
      )
      .toBe(2);
    expect(nativeEnds(identity)).toHaveLength(0);
  };
  const waitForInjection = async (text: string, identity: unknown) => {
    await expect
      .poll(
        () =>
          events.find(
            (event) =>
              event.type === "turn_event" &&
              matchesIdentity(event, identity) &&
              (event.event as { type?: string; content?: string }).type ===
                "soft_interrupt_injected" &&
              (event.event as { content?: string }).content === text,
          ),
        { timeout: 15_000 },
      )
      .toMatchObject({ identity, event: { type: "soft_interrupt_injected", content: text } });
    expect(
      events.filter((event) => event.type === "turn_started" && event.user_content === text),
    ).toHaveLength(0);
  };
  const finishNativeTurn = async (text: string, identity: unknown) => {
    expect((await client!.fetchAgent({ agentId: importedId! })).agent.status).toBe("running");
    let finished = false;
    const finish = client!.waitForFinish(importedId!, 15_000).then((result) => {
      finished = true;
      return result;
    });
    // A server round trip while the provider is held proves this is an active wait.
    expect((await client!.fetchAgent({ agentId: importedId! })).agent.status).toBe("running");
    expect(finished).toBe(false);
    reply(text);
    await expect.poll(() => nativeEnds(identity).length, { timeout: 15_000 }).toBe(1);
    await expect
      .poll(
        () =>
          events.filter(
            (event) =>
              event.type === "turn_event" &&
              event.end === "completed" &&
              matchesIdentity(event, identity),
          ).length,
        { timeout: 15_000 },
      )
      .toBe(1);
    expect((await finish).status).toBe("idle");
    expect(prematureIdle).toEqual([]);
    watchedIdentity = undefined;
  };
  let importedId: string | undefined;
  const reply = (text: string) => {
    const response = pending.shift()!;
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.end(
      `data: ${JSON.stringify({ id: "chat-e2e", object: "chat.completion.chunk", model: "gpt-5.2", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: "chat-e2e", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
    );
  };
  try {
    await expect
      .poll(
        () => {
          if (child.exitCode !== null) throw new Error(logs.join(""));
          return existsSync(socketPath);
        },
        { timeout: 15_000 },
      )
      .toBe(true);
    await new Promise<void>((resolve) => relay.listen(relayPath, resolve));
    peer = connect(socketPath);
    await new Promise<void>((resolve, reject) => {
      peer!.once("connect", resolve);
      peer!.once("error", reject);
    });
    createInterface({ input: peer }).on("line", (line) => events.push(JSON.parse(line)));
    peer.write(
      `${JSON.stringify({ type: "subscribe", id: 1, supports_turn_identity: true, working_dir: root, client_instance_id: "e2e-peer" })}\n`,
    );
    await expect
      .poll(() => events.find((event) => event.type === "session"), { timeout: 15_000 })
      .toMatchObject({ session_id: expect.any(String) });
    peer.write(`${JSON.stringify({ type: "message", id: 2, content: "BASELINE" })}\n`);
    await expect.poll(() => pending.length, { timeout: 15_000 }).toBe(1);
    reply("BASELINE-ANSWER");
    await expect
      .poll(
        () =>
          events.filter((event) => event.type === "turn_event" && event.end === "completed").length,
        { timeout: 15_000 },
      )
      .toBe(1);
    await mkdir(path.join(root, "bin"));
    await symlink(binary, path.join(root, "bin/jcode"));
    for (const [key, value] of Object.entries(env)) {
      if (key.startsWith("JCODE_") || key === "OPENAI_COMPAT_API_KEY") vi.stubEnv(key, value);
    }
    vi.stubEnv("JCODE_SOCKET", relayPath);
    vi.stubEnv("PATH", `${path.join(root, "bin")}${path.delimiter}${process.env.PATH}`);
    paseo = await createTestPaseoDaemon({ pluginsEnabled: true });
    client = new DaemonClient({ url: `ws://127.0.0.1:${paseo.port}/ws` });
    await client.connect();
    await client.fetchAgents({ subscribe: {} });
    const repo = fileURLToPath(new URL("../../../../..", import.meta.url));
    await client.installDirectoryPlugin(path.join(repo, "plugins/jcode-provider"));
    const sessionId = events.find((event) => event.type === "session")!.session_id;
    const imported = await client.importAgent({
      providerId: "jcode",
      providerHandleId: `plugin:${JSON.stringify({ version: 1, data: { sessionId } })}`,
      cwd: root,
    });
    importedId = imported.id;
    unsubscribeState = paseo.daemon.agentManager.subscribe(
      (event) => {
        if (
          event.type === "agent_state" &&
          watchedIdentity &&
          event.agent.lifecycle !== "running" &&
          nativeEnds(watchedIdentity).length === 0
        ) {
          prematureIdle.push({ at: performance.now(), lifecycle: event.agent.lifecycle });
        }
      },
      { agentId: imported.id, replayState: false },
    );
    await client.setAgentThinkingOption(imported.id, "high");
    const timeline = await client.fetchAgentTimeline(imported.id, {
      direction: "tail",
      limit: 0,
      projection: "canonical",
    });
    expect(
      timeline.entries
        .map((entry) => entry.item)
        .filter((item) => item.type === "user_message")
        .map((item) => item.text),
    ).toEqual(["BASELINE"]);
    const users = async () => {
      const page = await client!.fetchAgentTimeline(imported.id, {
        direction: "tail",
        limit: 0,
        projection: "canonical",
      });
      return page.entries
        .map((entry) => entry.item)
        .filter((item) => item.type === "user_message")
        .map((item) => item.text);
    };
    await client.sendMessage(imported.id, "FOREGROUND");
    await expect.poll(() => pending.length, { timeout: 15_000 }).toBe(1);
    const foregroundIdentity = await peerTurn("FOREGROUND");
    watchedIdentity = foregroundIdentity;
    peer.write(
      `${JSON.stringify({ type: "soft_interrupt", id: 3, content: "REVERSE-STEER", urgent: true })}\n`,
    );
    await expect
      .poll(() => events.filter((event) => event.type === "ack" && event.id === 3).length, {
        timeout: 15_000,
      })
      .toBe(2);
    // Injection occurs at the provider safe point. Release the response before awaiting it.
    reply("FOREGROUND-INTERMEDIATE");
    await expect
      .poll(users, { timeout: 15_000 })
      .toEqual(["BASELINE", "FOREGROUND", "REVERSE-STEER"]);
    await expect.poll(() => pending.length, { timeout: 15_000 }).toBe(1);
    await waitForInjection("REVERSE-STEER", foregroundIdentity);
    await finishNativeTurn("REVERSE-ANSWER", foregroundIdentity);
    peer.write(`${JSON.stringify({ type: "message", id: 4, content: "PEER-TURN" })}\n`);
    await expect.poll(() => pending.length, { timeout: 15_000 }).toBe(1);
    const forwardIdentity = await peerTurn("PEER-TURN");
    watchedIdentity = forwardIdentity;
    await expect
      .poll(async () => (await client!.fetchAgent({ agentId: imported.id })).agent.status, {
        timeout: 15_000,
      })
      .toBe("running");
    const forward = client.sendMessage(imported.id, "FORWARD-STEER", {
      activeTurnBehavior: "steer",
    });
    await waitForQueuedSteer("FORWARD-STEER", forwardIdentity);
    reply("PEER-INTERMEDIATE");
    await forward;
    await waitForInjection("FORWARD-STEER", forwardIdentity);
    await expect.poll(() => pending.length, { timeout: 15_000 }).toBe(1);
    await finishNativeTurn("FORWARD-ANSWER", forwardIdentity);
    expect(await users()).toEqual([
      "BASELINE",
      "FOREGROUND",
      "REVERSE-STEER",
      "PEER-TURN",
      "FORWARD-STEER",
    ]);
    expect(
      events.filter((event) => event.type === "turn_event" && event.end === "cancelled"),
    ).toEqual([]);

    peer.write(`${JSON.stringify({ type: "message", id: 5, content: "STOP-TURN" })}\n`);
    await expect.poll(() => pending.length, { timeout: 15_000 }).toBe(1);
    const toolResponse = pending.shift()!;
    toolResponse.writeHead(200, { "Content-Type": "text/event-stream" });
    toolResponse.end(
      `data: ${JSON.stringify({ id: "tool-e2e", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "stop-bash", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: "sleep 30" }) } }] }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: "tool-e2e", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
    );
    await expect
      .poll(
        () =>
          events.some(
            (event) =>
              event.type === "turn_event" &&
              (event.event as { type?: string; id?: string }).type === "tool_exec" &&
              (event.event as { id?: string }).id === "stop-bash",
          ),
        { timeout: 5_000 },
      )
      .toBe(true);
    const stoppedTurn = events.findLast((event) => event.type === "turn_started")!.identity;
    await client.cancelAgent(imported.id);
    await expect
      .poll(
        () =>
          events
            .filter((event) => event.type === "turn_event" && event.end === "cancelled")
            .map((event) => event.identity),
        { timeout: 5_000 },
      )
      .toEqual([stoppedTurn]);
    peer.write(`${JSON.stringify({ type: "message", id: 6, content: "RELOAD-SURVIVES" })}\n`);
    await expect.poll(() => pending.length, { timeout: 15_000 }).toBe(1);
    const refreshed = await Promise.race([
      client.refreshAgent(imported.id),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("refresh did not resolve while peer response held")),
          5_000,
        ),
      ),
    ]);
    expect(refreshed).toMatchObject({ agentId: imported.id });
    expect((await client.fetchAgent({ agentId: imported.id })).agent.status).toBe("running");
    const reloadIdentity = await peerTurn("RELOAD-SURVIVES");
    watchedIdentity = reloadIdentity;
    const afterReloadSteer = client.sendMessage(imported.id, "AFTER-RELOAD-STEER", {
      activeTurnBehavior: "steer",
    });
    await waitForQueuedSteer("AFTER-RELOAD-STEER", reloadIdentity);
    reply("RELOAD-INTERMEDIATE");
    await afterReloadSteer;
    await waitForInjection("AFTER-RELOAD-STEER", reloadIdentity);
    await expect.poll(() => pending.length, { timeout: 15_000 }).toBe(1);
    await finishNativeTurn("RELOAD-ANSWER", reloadIdentity);
    expect(
      events.filter((event) => event.type === "turn_event" && event.end === "cancelled"),
    ).toHaveLength(1);
    await client.archiveAgent(imported.id);
    peer.write(
      `${JSON.stringify({ type: "message", id: 7, content: "PASEO-CLOSED-PEER-ALIVE" })}\n`,
    );
    await expect.poll(() => pending.length, { timeout: 15_000 }).toBe(1);
    reply("PEER-INDEPENDENT");
    await expect
      .poll(
        () =>
          events.filter((event) => event.type === "turn_event" && event.end === "completed").length,
        { timeout: 15_000 },
      )
      .toBe(5);
    peer.destroy();
    const reopened = await client.importAgent({
      providerId: "jcode",
      providerHandleId: `plugin:${JSON.stringify({ version: 1, data: { sessionId } })}`,
      cwd: root,
    });
    await client.sendMessage(reopened.id, "PEER-CLOSED-PASEO-ALIVE");
    await expect.poll(() => pending.length, { timeout: 15_000 }).toBe(1);
    reply("PASEO-INDEPENDENT");
    expect((await client.waitForFinish(reopened.id, 15_000)).status).toBe("idle");
    expect(requests).toHaveLength(10);
    expect(
      events.find((event) => event.type === "turn_started" && event.user_content === "PEER-TURN"),
    ).toMatchObject({ origin: { kind: "client", client_instance_id: "e2e-peer" } });
    expect(
      events.find((event) => event.type === "turn_started" && event.user_content === "FOREGROUND"),
    ).toMatchObject({
      origin: { kind: "client", client_instance_id: expect.stringMatching(/^acp-/) },
    });
    const replayed = await client.fetchAgentTimeline(reopened.id, {
      direction: "tail",
      limit: 0,
      projection: "canonical",
    });
    const originalBaseline = timeline.entries
      .filter((entry) => entry.item.type === "user_message" && entry.item.text === "BASELINE")
      .map((entry) => entry.item.id);
    expect(
      replayed.entries
        .filter((entry) => entry.item.type === "user_message" && entry.item.text === "BASELINE")
        .map((entry) => entry.item.id),
    ).toEqual(originalBaseline);
    expect(relayErrors).toEqual([]);
  } catch (error) {
    throw new Error(
      `${String(error)}\n${logs.join("")}\n${JSON.stringify(events)}\nNATIVE-WIRE:${JSON.stringify(nativeWire)}\nRELAY-ERRORS:${JSON.stringify(relayErrors)}\nREQUESTS:${JSON.stringify(requests.map((request) => request.messages?.slice(-1)))}`,
      {
        cause: error,
      },
    );
  } finally {
    shuttingDown = true;
    for (const response of pending) response.destroy();
    peer?.destroy();
    unsubscribeState?.();
    await client?.close();
    await paseo?.close();
    const relayClosed = new Promise<void>((resolve) => relay.close(() => resolve()));
    await Promise.all(
      [...relaySockets].map(
        (socket) =>
          new Promise<void>((resolve) => {
            socket.once("close", () => resolve());
            socket.destroy();
          }),
      ),
    );
    await relayClosed;
    vi.unstubAllEnvs();
    const childExited = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else child.once("exit", () => resolve());
    });
    child.kill("SIGTERM");
    await childExited;
    model.closeAllConnections();
    await new Promise<void>((resolve) => model.close(() => resolve()));
    await removeTempDir(root);
  }
}, 60_000);

test("jcode import keeps the model the CLI session chose", async () => {
  if (!binary || !path.isAbsolute(binary))
    throw new Error("Set JCODE_E2E_BINARY to an absolute, pinned jcode executable");
  const root = await createTempDir("paseo-jcode-model-");
  const socketPath = path.join(root, "jcode.sock");
  const relayPath = path.join(root, "acp.sock");
  // Paseo reaches the daemon only through this relay, so it sees every request Paseo sends.
  const paseoRequests: Array<Record<string, unknown>> = [];
  const relaySockets = new Set<Socket>();
  const relayErrors: { connection: number; error: string }[] = [];
  let shuttingDown = false;
  let connectionSequence = 0;
  const relay = createSocketServer((adapter) => {
    const daemon = connect(socketPath);
    const connection = ++connectionSequence;
    let failed = false;
    const onError = (error: Error) => {
      if (!failed && !shuttingDown) relayErrors.push({ connection, error: error.message });
      failed = true;
      adapter.destroy();
      daemon.destroy();
    };
    for (const socket of [adapter, daemon]) {
      relaySockets.add(socket);
      socket.on("error", onError);
    }
    const lines = createInterface({ input: adapter });
    adapter.once("close", () => {
      relaySockets.delete(adapter);
      lines.close();
    });
    daemon.once("close", () => relaySockets.delete(daemon));
    // Readline forwards input errors through its own emitter, even with a socket handler.
    lines.on("error", onError);
    lines.on("line", (raw) => paseoRequests.push(JSON.parse(raw)));
    adapter.pipe(daemon);
    daemon.pipe(adapter);
  });
  const model = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.url?.endsWith("/models")) {
      response.setHeader("Content-Type", "application/json");
      response.end(
        JSON.stringify({
          data: [
            { id: "gpt-5.2", object: "model" },
            { id: "gpt-5.2-mini", object: "model" },
          ],
        }),
      );
      return;
    }
    const completion = JSON.parse(body) as { model: string; stream?: boolean };
    const content = `ANSWER from ${completion.model}`;
    if (completion.stream === true) {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end(
        `data: ${JSON.stringify({ id: "chat-e2e", object: "chat.completion.chunk", model: completion.model, choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: "chat-e2e", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      );
      return;
    }
    response.setHeader("Content-Type", "application/json");
    response.end(
      JSON.stringify({
        id: "chat-e2e",
        object: "chat.completion",
        model: completion.model,
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      }),
    );
  });
  await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
  const address = model.address();
  if (!address || typeof address === "string") throw new Error("Missing fake model port");
  const env = {
    ...process.env,
    JCODE_NO_TELEMETRY: "1",
    JCODE_HOME: path.join(root, "home"),
    JCODE_RUNTIME_DIR: root,
    JCODE_OPENAI_COMPAT_API_BASE: `http://127.0.0.1:${address.port}/v1`,
    JCODE_OPENAI_COMPAT_DEFAULT_MODEL: "gpt-5.2",
    OPENAI_COMPAT_API_KEY: "isolated-test-key",
  };
  const logs: string[] = [];
  const child = spawn(
    binary,
    ["--socket", socketPath, "--provider", "openai-compatible", "--model", "gpt-5.2", "serve"],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stdout.on("data", (data) => logs.push(String(data)));
  child.stderr.on("data", (data) => logs.push(String(data)));
  const events: Array<Record<string, unknown>> = [];
  let peer: Socket | undefined;
  let paseo: Awaited<ReturnType<typeof createTestPaseoDaemon>> | undefined;
  let client: DaemonClient | undefined;
  try {
    await expect
      .poll(
        () => {
          if (child.exitCode !== null) throw new Error(logs.join(""));
          return existsSync(socketPath);
        },
        { timeout: 15_000 },
      )
      .toBe(true);
    await new Promise<void>((resolve) => relay.listen(relayPath, resolve));
    peer = connect(socketPath);
    await new Promise<void>((resolve, reject) => {
      peer!.once("connect", resolve);
      peer!.once("error", reject);
    });
    createInterface({ input: peer }).on("line", (line) => events.push(JSON.parse(line)));
    peer.write(
      `${JSON.stringify({ type: "subscribe", id: 1, supports_turn_identity: true, working_dir: root, client_instance_id: "e2e-peer" })}\n`,
    );
    await expect
      .poll(() => events.find((event) => event.type === "session"), { timeout: 15_000 })
      .toMatchObject({ session_id: expect.any(String) });
    // The CLI user picks a model other than the daemon default, then works in the session.
    peer.write(`${JSON.stringify({ type: "set_model", id: 2, model: "gpt-5.2-mini" })}\n`);
    peer.write(`${JSON.stringify({ type: "message", id: 3, content: "BASELINE" })}\n`);
    await expect
      .poll(
        () =>
          events.filter((event) => event.type === "turn_event" && event.end === "completed").length,
        { timeout: 15_000 },
      )
      .toBe(1);

    await mkdir(path.join(root, "bin"));
    await symlink(binary, path.join(root, "bin/jcode"));
    for (const [key, value] of Object.entries(env)) {
      if (key.startsWith("JCODE_") || key === "OPENAI_COMPAT_API_KEY") vi.stubEnv(key, value);
    }
    vi.stubEnv("JCODE_SOCKET", relayPath);
    vi.stubEnv("PATH", `${path.join(root, "bin")}${path.delimiter}${process.env.PATH}`);
    paseo = await createTestPaseoDaemon({ pluginsEnabled: true });
    client = new DaemonClient({ url: `ws://127.0.0.1:${paseo.port}/ws` });
    await client.connect();
    await client.fetchAgents({ subscribe: {} });
    const repo = fileURLToPath(new URL("../../../../..", import.meta.url));
    await client.installDirectoryPlugin(path.join(repo, "plugins/jcode-provider"));
    const sessionId = events.find((event) => event.type === "session")!.session_id;
    const imported = await client.importAgent({
      providerId: "jcode",
      providerHandleId: `plugin:${JSON.stringify({ version: 1, data: { sessionId } })}`,
      cwd: root,
    });
    expect(imported.model).toContain("gpt-5.2-mini");
    expect(paseo.daemon.agentManager.getAgent(imported.id)?.config.model).toContain("gpt-5.2-mini");

    await client.refreshAgent(imported.id);
    expect((await client.fetchAgent({ agentId: imported.id }))?.agent.model).toContain(
      "gpt-5.2-mini",
    );
    expect(paseoRequests.filter((request) => request.type === "set_model")).toEqual([]);
    expect(relayErrors).toEqual([]);
  } catch (error) {
    throw new Error(
      `${String(error)}\n${logs.join("")}\n${JSON.stringify(events)}\nPASEO-REQUESTS:${JSON.stringify(paseoRequests)}\nRELAY-ERRORS:${JSON.stringify(relayErrors)}`,
      { cause: error },
    );
  } finally {
    shuttingDown = true;
    peer?.destroy();
    await client?.close();
    await paseo?.close();
    const relayClosed = new Promise<void>((resolve) => relay.close(() => resolve()));
    await Promise.all(
      [...relaySockets].map(
        (socket) =>
          new Promise<void>((resolve) => {
            socket.once("close", () => resolve());
            socket.destroy();
          }),
      ),
    );
    await relayClosed;
    vi.unstubAllEnvs();
    const childExited = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else child.once("exit", () => resolve());
    });
    child.kill("SIGTERM");
    await childExited;
    model.closeAllConnections();
    await new Promise<void>((resolve) => model.close(() => resolve()));
    await removeTempDir(root);
  }
}, 60_000);

interface NativeFrame {
  at: number;
  connection: number;
  direction: "request" | "response";
  id?: string;
  message: Record<string, unknown>;
  raw: string;
}
