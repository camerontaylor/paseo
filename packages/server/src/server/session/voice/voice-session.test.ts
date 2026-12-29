import { Readable } from "node:stream";
import type { VoiceSpeakHandler } from "../../voice-types.js";
import { EventEmitter } from "node:events";
import pino from "pino";
import { describe, expect, test, vi } from "vitest";

import { VoiceSession, type VoiceSessionHost } from "./voice-session.js";
import type { ManagedAgent } from "../../agent/agent-manager.js";
import type { AgentPermissionRequest, AgentStreamEvent } from "../../agent/agent-sdk-types.js";
import { answerFromToolPolicy } from "../../agent/tool-policy.js";
import { buildVoiceModeToolPolicy, stripVoiceModeToolPolicy } from "../../voice-config.js";
import type { ToolPolicy } from "@getpaseo/protocol/agent-types";
import type { SessionOutboundMessage } from "../../messages.js";
import type {
  SpeechToTextProvider,
  TextToSpeechProvider,
  StreamingTranscriptionCommittedEvent,
  StreamingTranscriptionEvent,
  StreamingTranscriptionSession,
} from "../../speech/speech-provider.js";
import type {
  TurnDetectionProvider,
  TurnDetectionSession,
} from "../../speech/turn-detection-provider.js";

const VOICE_AGENT_ID = "11111111-1111-4111-8111-111111111111";

class FakeVoiceTurnDetectionSession extends EventEmitter implements TurnDetectionSession {
  public readonly requiredSampleRate = 16000;

  async connect(): Promise<void> {}

  appendPcm16(_chunk: Buffer): void {}

  flush(): void {}
  reset(): void {}
  close(): void {}
}

class FakeVoiceSttSession extends EventEmitter implements StreamingTranscriptionSession {
  public readonly requiredSampleRate = 16000;
  public commitCount = 0;

  async connect(): Promise<void> {}

  appendPcm16(_pcm16le: Buffer): void {}

  commit(): void {
    this.commitCount += 1;
  }

  clear(): void {}
  close(): void {}

  emitCommitted(event: StreamingTranscriptionCommittedEvent): void {
    this.emit("committed", event);
  }

  emitTranscript(event: StreamingTranscriptionEvent): void {
    this.emit("transcript", event);
  }
}

/** Stands in for the agent's live run so tests can prove voice never touches it. */
interface FakeWorker {
  turnId: string;
  childHeartbeat: number;
  running: boolean;
}

interface FakeVoiceHost extends VoiceSessionHost {
  readonly emitted: SessionOutboundMessage[];
  readonly spokenInput: Array<{ agentId: string; text: string; messageId: string }>;
  readonly worker: FakeWorker;
}

function createFakeHost(): FakeVoiceHost {
  const emitted: SessionOutboundMessage[] = [];
  const spokenInput: Array<{ agentId: string; text: string; messageId: string }> = [];
  const worker: FakeWorker = { turnId: "active-turn", childHeartbeat: 1, running: true };
  return {
    emitted,
    spokenInput,
    worker,
    emit: (msg) => {
      emitted.push(msg);
    },
    loadAgent: async (agentId) =>
      ({ id: agentId, config: { systemPrompt: undefined } }) as unknown as ManagedAgent,
    sendSpokenInput: async (agentId, text, messageId) => {
      spokenInput.push({ agentId, text, messageId });
    },
  };
}

function createVoiceSession(tts: TextToSpeechProvider | null = null) {
  let speakHandler: VoiceSpeakHandler | undefined;
  const detector = new FakeVoiceTurnDetectionSession();
  const sttSession = new FakeVoiceSttSession();
  const stt: SpeechToTextProvider = {
    id: "local",
    createSession: vi.fn(() => sttSession),
  };
  const turnDetection: TurnDetectionProvider = {
    id: "local",
    createSession: vi.fn(() => detector),
  };
  const host = createFakeHost();
  const voiceSession = new VoiceSession({
    host,
    logger: pino({ level: "silent" }),
    sessionId: "voice-session-test",
    sttLanguage: "en",
    tts,
    voiceBridge: {
      registerVoiceSpeakHandler: (_id, _attachmentId, handler) => {
        speakHandler = handler;
        return "test-generation";
      },
    },
    stt,
    voice: { turnDetection },
  });
  return {
    voiceSession,
    detector,
    sttSession,
    host,
    speak: (args: Parameters<VoiceSpeakHandler>[0]) => {
      if (!speakHandler) throw new Error("Voice speak handler not registered");
      return speakHandler(args);
    },
  };
}

function isAudioOutput(message: SessionOutboundMessage): boolean {
  return message.type === "audio_output";
}

async function waitForAudioOutput(host: FakeVoiceHost): Promise<void> {
  await vi.waitFor(() =>
    expect(host.emitted.filter(isAudioOutput).length).toBeGreaterThanOrEqual(1),
  );
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("VoiceSession streaming transcription", () => {
  test("a negotiated attachment rejects missing tokens and stale mute/stop requests", async () => {
    const { voiceSession, host } = createVoiceSession();
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "start", {
      attachmentId: "attachment",
    });
    expect(voiceSession.acceptsInput()).toBe(false);
    expect(voiceSession.acceptsInput("attachment", "test-generation")).toBe(true);
    await voiceSession.handleSetVoiceMode(false, VOICE_AGENT_ID, "stale-stop", {
      attachmentId: "old",
      generation: "old",
    });
    expect(voiceSession.isActiveForAgent(VOICE_AGENT_ID)).toBe(true);
    expect(host.emitted).toContainEqual(
      expect.objectContaining({
        type: "set_voice_mode_response",
        payload: expect.objectContaining({ accepted: false, error: expect.any(String) }),
      }),
    );
    await voiceSession.cleanup();
  });

  test("stopping aborts synthesis before it can emit into a later attachment", async () => {
    let release!: () => void;
    let started!: () => void;
    const start = new Promise<void>((resolve) => {
      started = resolve;
    });
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tts: TextToSpeechProvider = {
      async synthesizeSpeech() {
        started();
        await barrier;
        return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
      },
    };
    const { voiceSession, host, speak } = createVoiceSession(tts);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const pending = speak({ text: "old attachment", callerAgentId: VOICE_AGENT_ID });
    await start;
    await voiceSession.handleSetVoiceMode(false, VOICE_AGENT_ID);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    release();
    await pending.catch(() => undefined);
    expect(host.emitted.filter(isAudioOutput)).toEqual([]);
    await voiceSession.cleanup();
  });

  test("reads new visible assistant text at turn end for a live session without speak", async () => {
    const tts: TextToSpeechProvider = {
      async synthesizeSpeech() {
        return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
      },
    };
    const { voiceSession, host } = createVoiceSession(tts);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    voiceSession.handleAgentEvent({ type: "turn_started", turnId: "turn" } as AgentStreamEvent);
    voiceSession.handleAgentEvent(
      {
        type: "timeline",
        item: { type: "assistant_message", text: "Visible answer." },
        turnId: "turn",
      } as AgentStreamEvent,
      { seq: 1, epoch: "epoch" },
    );
    voiceSession.handleAgentEvent({ type: "turn_completed", turnId: "turn" } as AgentStreamEvent);
    try {
      await waitForAudioOutput(host);
      const audio = host.emitted.find((message) => message.type === "audio_output");
      if (audio?.type !== "audio_output") throw new Error("Missing fallback playback");
      voiceSession.handleAudioPlayed(audio.payload.id);
      await settle();
      expect(host.emitted.filter(isAudioOutput)).toHaveLength(1);
    } finally {
      await voiceSession.cleanup();
    }
  });

  test("fallback excludes other turns, reasoning, tool text and duplicate timeline delivery", async () => {
    const read: string[] = [];
    const tts: TextToSpeechProvider = {
      async synthesizeSpeech(text) {
        read.push(text);
        return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
      },
    };
    const { voiceSession, host } = createVoiceSession(tts);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    voiceSession.handleAgentEvent({ type: "turn_started", provider: "codex", turnId: "current" });
    for (const item of [
      { type: "reasoning", text: "PRIVATE REASONING" },
      { type: "tool_call", name: "shell", input: { text: "PRIVATE TOOL" } },
    ])
      voiceSession.handleAgentEvent(
        { type: "timeline", provider: "codex", turnId: "current", item } as AgentStreamEvent,
        { seq: 1, epoch: "e" },
      );
    voiceSession.handleAgentEvent(
      {
        type: "timeline",
        provider: "codex",
        turnId: "old",
        item: { type: "assistant_message", text: "PRIVATE OLD TURN" },
      },
      { seq: 2, epoch: "e" },
    );
    const visible = {
      type: "timeline",
      provider: "codex",
      turnId: "current",
      item: { type: "assistant_message", text: "Visible." },
    } as const;
    voiceSession.handleAgentEvent(visible as AgentStreamEvent, { seq: 3, epoch: "e" });
    voiceSession.handleAgentEvent(visible as AgentStreamEvent, { seq: 3, epoch: "e" });
    voiceSession.handleAgentEvent({ type: "turn_completed", provider: "codex", turnId: "old" });
    expect(read).toEqual([]);
    voiceSession.handleAgentEvent({ type: "turn_completed", provider: "codex", turnId: "current" });
    await waitForAudioOutput(host);
    expect(read).toEqual(["Visible."]);
    await voiceSession.cleanup();
  });

  test("an interrupted speak suppresses fallback for that same turn", async () => {
    const tts: TextToSpeechProvider = {
      async synthesizeSpeech() {
        return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
      },
    };
    const { voiceSession, host, speak } = createVoiceSession(tts);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    voiceSession.handleAgentEvent({ type: "turn_started", provider: "codex", turnId: "turn" });
    const playback = speak({ text: "Already attempted", callerAgentId: VOICE_AGENT_ID });
    await waitForAudioOutput(host);
    await voiceSession.handleAbort();
    expect(await playback).toEqual({ ok: false, reason: "interrupted" });
    // A duplicate start event must not reset the invocation marker.
    voiceSession.handleAgentEvent({ type: "turn_started", provider: "codex", turnId: "turn" });
    voiceSession.handleAgentEvent(
      {
        type: "timeline",
        provider: "codex",
        turnId: "turn",
        item: { type: "assistant_message", text: "Already attempted" },
      },
      { seq: 1, epoch: "e" },
    );
    voiceSession.handleAgentEvent({ type: "turn_completed", provider: "codex", turnId: "turn" });
    await settle();
    expect(host.emitted.filter(isAudioOutput)).toHaveLength(1);
    await voiceSession.cleanup();
  });

  test("barge-in stops playback while the active turn and child keep working", async () => {
    const tts: TextToSpeechProvider = {
      async synthesizeSpeech() {
        return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
      },
    };
    const { voiceSession, detector, sttSession, host, speak } = createVoiceSession(tts);
    const worker = host.worker;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const playback = speak({ text: "A spoken response." });
    try {
      await waitForAudioOutput(host);
      detector.emit("speech_started");
      await settle();
      expect(host.emitted).toContainEqual(
        expect.objectContaining({
          type: "voice_input_state",
          payload: expect.objectContaining({ isSpeaking: true }),
        }),
      );
      // The agent and its child are the same objects, still running, untouched.
      expect(host.worker).toBe(worker);
      expect(host.worker).toEqual({ turnId: "active-turn", childHeartbeat: 1, running: true });
      await playback;
      // A response that arrives while the user is still talking waits for their turn to end.
      const nextPlayback = speak({
        text: "The next response still plays.",
        callerAgentId: VOICE_AGENT_ID,
      });
      await settle();
      expect(host.emitted.filter(isAudioOutput)).toHaveLength(1);
      detector.emit("speech_stopped");
      await settle();
      sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
      sttSession.emitTranscript({ segmentId: "segment-1", transcript: "go on", isFinal: true });
      await vi.waitFor(() => expect(host.emitted.filter(isAudioOutput)).toHaveLength(2));
      const latest = host.emitted.findLast((message) => message.type === "audio_output");
      if (latest?.type !== "audio_output") throw new Error("Missing next audio output");
      voiceSession.handleAudioPlayed(latest.payload.id);
      await nextPlayback;
    } finally {
      await voiceSession.cleanup();
      await playback.catch(() => {});
    }
  });

  test("session abort stops later audio even when the speak tool supplies its own signal", async () => {
    const tts: TextToSpeechProvider = {
      async synthesizeSpeech() {
        return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
      },
    };
    const { voiceSession, host, speak } = createVoiceSession(tts);
    const external = new AbortController();
    let abortRequested = false;
    const emit = host.emit;
    function acknowledgeLaterAudio(message: SessionOutboundMessage) {
      emit(message);
      if (message.type === "audio_output" && abortRequested)
        voiceSession.handleAudioPlayed(message.payload.id);
    }
    host.emit = acknowledgeLaterAudio;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const playback = speak({
      text: "First sentence. Second sentence. Third sentence.",
      signal: external.signal,
    });
    try {
      await waitForAudioOutput(host);
      abortRequested = true;
      // Voice mode sends the next sentence ahead of the confirmation, so a second segment may
      // already be out when the abort arrives. Nothing may be emitted after it.
      const emittedAtAbort = host.emitted.filter(isAudioOutput).length;
      await voiceSession.handleAbort();
      await playback;
      expect(host.emitted.filter(isAudioOutput)).toHaveLength(emittedAtAbort);
      expect(emittedAtAbort).toBeLessThanOrEqual(2);
      expect(external.signal.aborted).toBe(false);
    } finally {
      external.abort();
      await voiceSession.cleanup();
      await playback.catch(() => {});
    }
  });

  test("abort leaves the worker and its child alive", async () => {
    const { voiceSession, host } = createVoiceSession();
    const worker = host.worker;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    await voiceSession.handleAbort();
    expect(host.worker).toBe(worker);
    expect(host.worker.running).toBe(true);
    expect(host.worker.childHeartbeat).toBe(1);

    await voiceSession.cleanup();
  });

  test("stopping and restarting voice preserves the provider turn and child", async () => {
    const { voiceSession, host } = createVoiceSession();
    const worker = host.worker;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "start");
    await voiceSession.handleSetVoiceMode(false, VOICE_AGENT_ID, "stop");
    expect(host.worker).toBe(worker);
    expect(host.worker.running).toBe(true);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "restart");
    expect(host.worker.turnId).toBe("active-turn");
    expect(host.worker.childHeartbeat).toBe(1);
    await voiceSession.cleanup();
  });

  test("delivers the streaming final transcript to the agent exactly once", async () => {
    const { voiceSession, detector, sttSession, host } = createVoiceSession();

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    detector.emit("speech_started");
    await settle();
    detector.emit("speech_stopped");
    await settle();
    sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    sttSession.emitTranscript({
      segmentId: "segment-1",
      transcript: "ship the streaming final",
      isFinal: true,
      language: "en",
      avgLogprob: -0.1,
      isLowConfidence: false,
    });
    await settle();

    expect(sttSession.commitCount).toBe(1);
    expect(host.spokenInput).toEqual([
      expect.objectContaining({
        agentId: VOICE_AGENT_ID,
        text: "ship the streaming final",
        messageId: expect.any(String),
      }),
    ]);
    expect(host.emitted).toContainEqual(
      expect.objectContaining({
        type: "transcription_result",
        payload: expect.objectContaining({
          text: "ship the streaming final",
          language: "en",
          avgLogprob: -0.1,
          queued: true,
          messageId: expect.any(String),
        }),
      }),
    );

    await voiceSession.cleanup();
  });

  test("emits an empty transcript on finalization timeout without submitting to the agent", async () => {
    vi.useFakeTimers();
    try {
      const { voiceSession, detector, sttSession, host } = createVoiceSession();

      await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
      detector.emit("speech_started");
      await settle();
      detector.emit("speech_stopped");
      await settle();
      sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });

      await vi.advanceTimersByTimeAsync(10_000);
      await settle();

      expect(host.spokenInput).toEqual([]);
      const transcriptIndex = host.emitted.findIndex(
        (message) => message.type === "transcription_result" && message.payload.text === "",
      );
      const issueIndex = host.emitted.findIndex(
        (message) =>
          message.type === "voice_input_state" && message.payload.recognitionIssue === "timed_out",
      );
      expect(transcriptIndex).toBeGreaterThanOrEqual(0);
      // The issue follows the empty transcript, which is what returns the app to listening.
      expect(issueIndex).toBeGreaterThan(transcriptIndex);

      await voiceSession.cleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  test("reports a long utterance that recognized nothing, but not a short noise", async () => {
    vi.useFakeTimers();
    try {
      const { voiceSession, detector, sttSession, host } = createVoiceSession();
      await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "start");
      async function utterance(segmentId: string, speechMs: number) {
        detector.emit("speech_started");
        await settle();
        await vi.advanceTimersByTimeAsync(speechMs);
        detector.emit("speech_stopped");
        await settle();
        sttSession.emitCommitted({ segmentId, previousSegmentId: null });
        sttSession.emitTranscript({
          segmentId,
          transcript: "",
          isFinal: true,
          isLowConfidence: true,
        });
        await settle();
        await settle();
      }
      function issues() {
        return host.emitted.flatMap((message) =>
          message.type === "voice_input_state" && message.payload.recognitionIssue
            ? [message.payload.recognitionIssue]
            : [],
        );
      }

      await utterance("cough", 1_100);
      expect(issues()).toEqual([]);
      await utterance("mumble", 2_500);
      expect(issues()).toEqual(["nothing_recognized"]);
      expect(host.spokenInput).toEqual([]);

      await voiceSession.cleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  test("reports a recognizer error", async () => {
    const { voiceSession, sttSession, host } = createVoiceSession();
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    sttSession.emit("error", new Error("speech worker exited"));
    await settle();

    expect(host.emitted).toContainEqual(
      expect.objectContaining({
        type: "voice_input_state",
        payload: expect.objectContaining({ isSpeaking: false, recognitionIssue: "failed" }),
      }),
    );
    await voiceSession.cleanup();
  });

  test("filters a low-confidence streaming final without submitting to the agent", async () => {
    const { voiceSession, detector, sttSession, host } = createVoiceSession();

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    detector.emit("speech_started");
    await settle();
    detector.emit("speech_stopped");
    await settle();
    sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    sttSession.emitTranscript({
      segmentId: "segment-1",
      transcript: "background noise",
      isFinal: true,
      avgLogprob: -2.5,
      isLowConfidence: true,
    });
    await settle();

    expect(host.spokenInput).toEqual([]);
    expect(host.emitted).toContainEqual(
      expect.objectContaining({
        type: "transcription_result",
        payload: expect.objectContaining({
          text: "",
          avgLogprob: -2.5,
          isLowConfidence: true,
        }),
      }),
    );

    await voiceSession.cleanup();
  });

  test("plays a speak call made after a turn that ended with an empty transcript", async () => {
    vi.useFakeTimers();
    try {
      const tts: TextToSpeechProvider = {
        async synthesizeSpeech() {
          return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
        },
      };
      const { voiceSession, detector, sttSession, host, speak } = createVoiceSession(tts);
      await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
      detector.emit("speech_started");
      await settle();
      detector.emit("speech_stopped");
      await settle();
      sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
      await vi.advanceTimersByTimeAsync(10_000);
      await settle();

      const playback = speak({ text: "A worker report.", callerAgentId: VOICE_AGENT_ID });
      try {
        await vi.waitFor(() => expect(host.emitted.filter(isAudioOutput)).toHaveLength(1));
      } finally {
        await voiceSession.cleanup();
        await playback.catch(() => {});
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("holds a speak call that arrives while the user is talking until the turn ends", async () => {
    const tts: TextToSpeechProvider = {
      async synthesizeSpeech() {
        return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
      },
    };
    const { voiceSession, detector, sttSession, host, speak } = createVoiceSession(tts);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    detector.emit("speech_started");
    await settle();

    const playback = speak({ text: "A worker report.", callerAgentId: VOICE_AGENT_ID });
    try {
      await settle();
      expect(host.emitted.filter(isAudioOutput)).toHaveLength(0);

      detector.emit("speech_stopped");
      await settle();
      sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
      sttSession.emitTranscript({
        segmentId: "segment-1",
        transcript: "what did the worker find",
        isFinal: true,
        language: "en",
        avgLogprob: -0.1,
        isLowConfidence: false,
      });

      await vi.waitFor(() => expect(host.emitted.filter(isAudioOutput)).toHaveLength(1));
    } finally {
      await voiceSession.cleanup();
      await playback.catch(() => {});
    }
  });

  test("drops a held speak call when voice mode is turned off during the user's turn", async () => {
    const tts: TextToSpeechProvider = {
      async synthesizeSpeech() {
        return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
      },
    };
    const { voiceSession, detector, host, speak } = createVoiceSession(tts);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    detector.emit("speech_started");
    await settle();

    const playback = speak({ text: "A late report.", callerAgentId: VOICE_AGENT_ID });
    try {
      await settle();
      await voiceSession.handleSetVoiceMode(false, VOICE_AGENT_ID);
      await playback.catch(() => {});
      await settle();

      expect(host.emitted.filter(isAudioOutput)).toHaveLength(0);
    } finally {
      await voiceSession.cleanup();
    }
  });

  test("a held speak call returns when its own signal aborts, without waiting for the turn to end", async () => {
    const { voiceSession, detector, host, speak } = createVoiceSession();
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    detector.emit("speech_started");
    await settle();

    const cancel = new AbortController();
    const playback = speak({
      text: "A cancelled report.",
      callerAgentId: VOICE_AGENT_ID,
      signal: cancel.signal,
    });
    try {
      await settle();
      cancel.abort();
      await playback;
      expect(host.emitted.filter(isAudioOutput)).toHaveLength(0);
    } finally {
      await voiceSession.cleanup();
    }
  });

  test("admission completing during detach never acknowledges on the released attachment", async () => {
    const { voiceSession, detector, sttSession, host } = createVoiceSession();
    let finish!: () => void;
    const admission = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    host.sendSpokenInput = admission;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "first", { attachmentId: "first" });
    detector.emit("speech_started");
    await settle();
    detector.emit("speech_stopped");
    await settle();
    sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    sttSession.emitTranscript({
      segmentId: "segment-1",
      transcript: "original speech",
      isFinal: true,
    });
    await vi.waitFor(() => expect(admission).toHaveBeenCalledOnce());
    const detached = voiceSession.handleSetVoiceMode(false, VOICE_AGENT_ID, "stop", {
      attachmentId: "first",
      generation: "test-generation",
    });
    await settle();
    host.emitted.length = 0;
    finish();
    await detached;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "replacement", {
      attachmentId: "second",
    });
    await settle();
    expect(host.emitted.some((message) => message.type === "transcription_result")).toBe(false);
    await voiceSession.cleanup();
  });

  test("a queued-speech failure is reported instead of acknowledged as heard", async () => {
    const { voiceSession, detector, sttSession, host } = createVoiceSession();
    const failingHost = host as FakeVoiceHost & {
      sendSpokenInput: (agentId: string, text: string, messageId: string) => Promise<void>;
    };
    failingHost.sendSpokenInput = async () => {
      throw new Error("Agent message queue is unavailable");
    };

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    detector.emit("speech_started");
    await settle();
    detector.emit("speech_stopped");
    await settle();
    sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    sttSession.emitTranscript({
      segmentId: "segment-1",
      transcript: "reach the agent",
      isFinal: true,
    });
    await settle();

    expect(host.emitted).toContainEqual(
      expect.objectContaining({
        type: "voice_input_state",
        payload: expect.objectContaining({
          isSpeaking: false,
          error: expect.stringContaining("Could not queue speech"),
        }),
      }),
    );
    expect(host.emitted.some((message) => message.type === "transcription_result")).toBe(false);

    await voiceSession.cleanup();
  });

  const ownPolicy: ToolPolicy = {
    // The caller's own speak approval has to survive voice mode.
    preapproved: [
      { kind: "mcp", server: "paseo", tool: "speak" },
      { kind: "tool", name: "Read" },
    ],
    unmatched: "deny",
  };

  test.each([
    ["its own policy", ownPolicy],
    ["a policy left over from an unfinished voice session", buildVoiceModeToolPolicy(ownPolicy)],
  ])("approves speak for voice mode and restores an agent with %s", (_, stored) => {
    // The fork never reloads a session when voice attaches, so there are no reload overrides to
    // inspect. These pin the policy helpers that upstream's reload carried.
    const voicePolicy = buildVoiceModeToolPolicy(stripVoiceModeToolPolicy(stored));
    const request = (input: Partial<AgentPermissionRequest>): AgentPermissionRequest => ({
      id: "permission",
      provider: "claude",
      kind: "tool",
      name: "speak",
      ...input,
    });

    const speakRequests = [
      request({ name: "mcp__paseo__speak", mcp: { server: "paseo", tool: "speak" } }),
      request({ name: "speak" }),
      request({ name: "paseo_speak" }),
    ];
    for (const speak of speakRequests) {
      expect(answerFromToolPolicy(voicePolicy, speak)).toEqual({ behavior: "allow" });
    }
    expect(
      answerFromToolPolicy(
        voicePolicy,
        request({ name: "mcp__other__speak", mcp: { server: "other", tool: "speak" } }),
      ),
    ).toMatchObject({ behavior: "deny" });

    expect(stripVoiceModeToolPolicy(voicePolicy)).toEqual(ownPolicy);
  });
});
