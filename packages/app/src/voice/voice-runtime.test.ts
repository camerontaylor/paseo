import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonServerInfo } from "@/stores/session-store";
import type { AudioEngine } from "@/audio";
import { createVoiceRuntime, type VoiceSessionAdapter } from "@/voice/voice-runtime";
import { loadThinkingCue } from "@/voice/thinking-cue";
import { REALTIME_VOICE_VAD_CONFIG } from "@/voice/realtime-voice-config";
import type { VoiceFailureKind } from "@/voice/voice-failure";
import { createVoiceFailureCue, createVoiceReconnectedCue } from "@/voice/voice-failure-cue";

const CUE_MIME_TYPE = "audio/pcm;rate=16000;bits=16";
const THINKING_TONE_MIN_SILENCE_MS = 1500;
const SEGMENT_MIME_TYPE = "audio/pcm;rate=24000;bits=16";

// Resolved before fake timers install so cue loading never waits on real module IO.
const preloadedCue = await loadThinkingCue();
const loadPreloadedCue = async () => preloadedCue;

function createAudioEngineMock(): AudioEngine {
  return {
    initialize: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(undefined),
    startCapture: vi.fn().mockResolvedValue(undefined),
    stopCapture: vi.fn().mockResolvedValue(undefined),
    toggleMute: vi.fn().mockReturnValue(true),
    isMuted: vi.fn().mockReturnValue(false),
    play: vi.fn().mockResolvedValue(0.1),
    stop: vi.fn(),
    clearQueue: vi.fn(),
    isPlaying: vi.fn().mockReturnValue(false),
  };
}

function createSessionAdapter(serverId = "server-1"): VoiceSessionAdapter {
  return {
    serverId,
    setVoiceMode: vi.fn(async () => ({})),
    sendVoiceAudioChunk: vi.fn().mockResolvedValue(undefined),
    audioPlayed: vi.fn().mockResolvedValue(undefined),
    readVoiceInputReceipts: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    abortRequest: vi.fn().mockResolvedValue(undefined),
    setAssistantAudioPlaying: vi.fn(),
  };
}

function createAudioPayload(args: {
  id: string;
  groupId: string;
  chunkIndex: number;
  isLastChunk: boolean;
  isVoiceMode?: boolean;
}) {
  return {
    id: args.id,
    groupId: args.groupId,
    chunkIndex: args.chunkIndex,
    isLastChunk: args.isLastChunk,
    isVoiceMode: args.isVoiceMode ?? true,
    format: "pcm",
    audio: Buffer.from(`chunk-${args.chunkIndex}`).toString("base64"),
  } as const;
}

function createServerInfo(): DaemonServerInfo {
  return {
    serverId: "server-1",
    hostname: "host",
    version: "1.0.0",
    capabilities: {
      voice: {
        dictation: { enabled: true, reason: "" },
        voice: { enabled: true, reason: "" },
      },
    },
  };
}

function createRuntime(options?: {
  engine?: AudioEngine;
  getServerInfo?: (serverId: string) => DaemonServerInfo | null;
}) {
  const engine = options?.engine ?? createAudioEngineMock();
  const deactivateKeepAwake = vi.fn().mockResolvedValue(undefined);
  const runtime = createVoiceRuntime({
    engine,
    getServerInfo: options?.getServerInfo ?? (() => createServerInfo()),
    activateKeepAwake: vi.fn().mockResolvedValue(undefined),
    deactivateKeepAwake,
    loadThinkingCue: loadPreloadedCue,
  });

  return { runtime, engine, deactivateKeepAwake };
}

describe("voice runtime", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts voice when adapter is ready", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");

    expect(engine.initialize).toHaveBeenCalled();
    expect(adapter.setVoiceMode).toHaveBeenCalledWith(true, "agent-1");
    expect(engine.startCapture).toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: "listening",
      isVoiceMode: true,
      activeServerId: "server-1",
      activeAgentId: "agent-1",
    });
  });

  it("streams continuous PCM chunks and waits after receiving a transcript", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.handleCapturePcm(new Uint8Array(32000));
    expect(runtime.getSnapshot().phase).toBe("listening");

    expect(adapter.sendVoiceAudioChunk).toHaveBeenLastCalledWith(
      expect.any(String),
      "audio/pcm;rate=16000;bits=16",
    );

    runtime.onTranscriptionResult("server-1", "hello");
    expect(runtime.getSnapshot().phase).toBe("waiting");
  });

  it("moves from listening to playing on the first assistant audio", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine: _engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onAssistantAudioStarted("server-1");

    expect(runtime.getSnapshot().phase).toBe("playing");
    expect(adapter.setAssistantAudioPlaying).toHaveBeenCalledWith(true);
  });

  it("starts playback on the first chunk before isLastChunk arrives", async () => {
    const adapter = createSessionAdapter();
    let resolvePlay!: (duration: number) => void;
    const engine = createAudioEngineMock();
    vi.mocked(engine.play).mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          resolvePlay = resolve;
        }),
    );
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    vi.mocked(engine.play).mockClear();

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-0",
        groupId: "group-1",
        chunkIndex: 0,
        isLastChunk: false,
      }),
    );

    await vi.waitFor(() => {
      expect(engine.play).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot().phase).toBe("playing");
      expect(adapter.audioPlayed).not.toHaveBeenCalled();
    });

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-1",
        groupId: "group-1",
        chunkIndex: 1,
        isLastChunk: true,
      }),
    );

    expect(engine.play).toHaveBeenCalledTimes(1);
    resolvePlay(0.1);

    await vi.waitFor(() => {
      expect(adapter.audioPlayed).toHaveBeenCalledWith("chunk-0");
      expect(engine.play).toHaveBeenCalledTimes(2);
    });
  });

  it("acknowledges chunks only after they are consumed and finishes after the final chunk", async () => {
    const adapter = createSessionAdapter();
    const playResolvers: Array<(duration: number) => void> = [];
    const engine = createAudioEngineMock();
    vi.mocked(engine.play).mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          playResolvers.push(resolve);
        }),
    );
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    vi.mocked(engine.play).mockClear();
    playResolvers.length = 0;

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-0",
        groupId: "group-1",
        chunkIndex: 0,
        isLastChunk: false,
      }),
    );
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-1",
        groupId: "group-1",
        chunkIndex: 1,
        isLastChunk: true,
      }),
    );

    await vi.waitFor(() => {
      expect(engine.play).toHaveBeenCalledTimes(1);
    });
    expect(adapter.audioPlayed).not.toHaveBeenCalled();

    playResolvers.shift()!(0.1);
    await vi.waitFor(() => {
      expect(adapter.audioPlayed).toHaveBeenCalledWith("chunk-0");
      expect(engine.play).toHaveBeenCalledTimes(2);
    });

    playResolvers.shift()!(0.1);
    await vi.waitFor(() => {
      expect(adapter.audioPlayed).toHaveBeenCalledWith("chunk-1");
      expect(runtime.getSnapshot().phase).toBe("waiting");
    });
  });

  it("leaves playback phase unchanged after assistant playback while the turn is still active", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    runtime.onAssistantAudioStarted("server-1");
    runtime.onAssistantAudioFinished("server-1");

    expect(runtime.getSnapshot().phase).toBe("waiting");
    await vi.advanceTimersByTimeAsync(THINKING_TONE_MIN_SILENCE_MS);
    expect(engine.play).toHaveBeenCalled();
  });

  it("starts the thinking tone once the wait for a reply outlasts an inter-segment gap", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");

    expect(runtime.getSnapshot().phase).toBe("waiting");
    await vi.advanceTimersByTimeAsync(THINKING_TONE_MIN_SILENCE_MS - 1);
    expect(engine.play).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(engine.play).toHaveBeenCalled();
  });

  it("does not restart the thinking tone from local detection jitter while waiting", async () => {
    const adapter = createSessionAdapter();
    let resolvePlay!: (duration: number) => void;
    const engine = createAudioEngineMock();
    vi.mocked(engine.play).mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          resolvePlay = resolve;
        }),
    );
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");

    expect(runtime.getSnapshot().phase).toBe("waiting");
    await vi.advanceTimersByTimeAsync(THINKING_TONE_MIN_SILENCE_MS);
    expect(engine.play).toHaveBeenCalledTimes(1);
    vi.mocked(engine.stop).mockClear();
    vi.mocked(engine.clearQueue).mockClear();

    runtime.handleCaptureVolume(REALTIME_VOICE_VAD_CONFIG.volumeThreshold + 0.05);
    runtime.handleCaptureVolume(0);

    expect(engine.stop).not.toHaveBeenCalled();
    expect(engine.clearQueue).not.toHaveBeenCalled();
    expect(engine.play).toHaveBeenCalledTimes(1);

    runtime.onServerSpeechStateChanged("server-1", true);

    expect(engine.stop).not.toHaveBeenCalled();
    expect(engine.clearQueue).not.toHaveBeenCalled();
    expect(vi.mocked(engine.play).mock.calls[0][1]?.aborted).toBe(true);

    resolvePlay(0.1);
  });

  it("does not play the thinking tone in the gap between two segments of one reply", async () => {
    const adapter = createSessionAdapter();
    const engine = createAudioEngineMock();
    const played: string[] = [];
    vi.mocked(engine.play).mockImplementation(async (source: { type: string }) => {
      played.push(source.type);
      return 0.1;
    });
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "seg-1-chunk-0",
        groupId: "seg-1",
        chunkIndex: 0,
        isLastChunk: true,
      }),
    );
    await vi.waitFor(() => {
      expect(runtime.getSnapshot().phase).toBe("waiting");
    });

    await vi.advanceTimersByTimeAsync(400);

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "seg-2-chunk-0",
        groupId: "seg-2",
        chunkIndex: 0,
        isLastChunk: true,
      }),
    );
    await vi.waitFor(() => {
      expect(played).toContain(SEGMENT_MIME_TYPE);
    });

    const replyStart = played.indexOf(SEGMENT_MIME_TYPE);
    expect(replyStart).toBeGreaterThanOrEqual(0);
    expect(played.slice(replyStart).filter((type) => type === CUE_MIME_TYPE)).toEqual([]);
  });

  it("returns to listening after assistant playback once the turn is complete", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    await vi.advanceTimersByTimeAsync(THINKING_TONE_MIN_SILENCE_MS);
    runtime.onAssistantAudioStarted("server-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_completed");
    runtime.onAssistantAudioFinished("server-1");

    expect(runtime.getSnapshot().phase).toBe("listening");
    expect(engine.play).toHaveBeenCalled();
  });

  it("keeps local volume alone non-authoritative for playback interruption", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    runtime.onAssistantAudioStarted("server-1");
    vi.mocked(engine.stop).mockClear();
    vi.mocked(engine.clearQueue).mockClear();

    runtime.handleCaptureVolume(0.5);
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(false);
    expect(adapter.abortRequest).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe("playing");
  });

  it("keeps the meter white state driven by server speech detection", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.handleCaptureVolume(0.7);

    expect(runtime.getTelemetrySnapshot()).toMatchObject({
      volume: expect.any(Number),
      isSpeaking: false,
    });

    runtime.onServerSpeechStateChanged("server-1", true);
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(true);

    runtime.onServerSpeechStateChanged("server-1", false);
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(false);
  });

  it("stops assistant playback immediately when server speech starts", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onAssistantAudioStarted("server-1");

    runtime.onServerSpeechStateChanged("server-1", true);

    expect(engine.stop).toHaveBeenCalled();
    expect(engine.clearQueue).toHaveBeenCalled();
    expect(adapter.setAssistantAudioPlaying).toHaveBeenCalledWith(false);
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(true);
  });

  it("drops queued voice chunks that arrive after server speech interrupts playback", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    vi.mocked(engine.play).mockClear();

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-0",
        groupId: "group-1",
        chunkIndex: 0,
        isLastChunk: false,
      }),
    );
    await vi.waitFor(() => {
      expect(engine.play).toHaveBeenCalledTimes(1);
    });

    runtime.onServerSpeechStateChanged("server-1", true);
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-1",
        groupId: "group-1",
        chunkIndex: 1,
        isLastChunk: true,
      }),
    );

    expect(engine.stop).toHaveBeenCalled();
    expect(engine.clearQueue).toHaveBeenCalled();
    expect(vi.mocked(adapter.audioPlayed).mock.calls.flat()).not.toContain("chunk-1");
  });

  it("keeps the composer in voice mode until cleanup completes", async () => {
    const { runtime } = createRuntime();
    runtime.registerSession(createSessionAdapter());
    await runtime.startVoice("server-1", "agent-1");

    const stopping = runtime.stopVoice();
    expect(runtime.isVoiceModeForAgent("server-1", "agent-1")).toBe(true);
    await stopping;
    expect(runtime.isVoiceModeForAgent("server-1", "agent-1")).toBe(false);
  });

  it("clears speech telemetry as soon as shutdown begins", async () => {
    const { runtime } = createRuntime();
    runtime.registerSession(createSessionAdapter());
    await runtime.startVoice("server-1", "agent-1");
    runtime.onServerSpeechStateChanged("server-1", true);

    const stopping = runtime.stopVoice();
    runtime.onServerSpeechStateChanged("server-1", false);
    runtime.handleCaptureVolume(0.7);
    expect(runtime.getTelemetrySnapshot()).toMatchObject({
      isSpeaking: false,
      segmentDuration: 0,
      volume: 0,
    });
    await stopping;
  });

  it("ignores reconnect completion during shutdown", async () => {
    const { runtime } = createRuntime();
    const adapter = createSessionAdapter();
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");
    const reconnect = Promise.withResolvers<void>();
    const disable = Promise.withResolvers<void>();
    adapter.setVoiceMode = (enabled) =>
      (enabled ? reconnect.promise : disable.promise).then(() => ({}));
    runtime.updateSessionConnection("server-1", false);
    runtime.updateSessionConnection("server-1", true);

    const stopping = runtime.stopVoice();
    reconnect.resolve();
    await vi.advanceTimersByTimeAsync(0);
    runtime.handleCapturePcm(new Uint8Array(32));
    expect(adapter.sendVoiceAudioChunk).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().isVoiceSwitching).toBe(true);
    disable.resolve();
    await stopping;
  });

  it("acknowledges audio without playing it during shutdown", async () => {
    const { runtime, engine } = createRuntime();
    const adapter = createSessionAdapter();
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");

    const stopping = runtime.stopVoice();
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "late",
        groupId: "group",
        chunkIndex: 0,
        isLastChunk: false,
      }),
    );
    await stopping;
    expect(adapter.audioPlayed).toHaveBeenCalledWith("late");
    expect(engine.play).not.toHaveBeenCalled();

    await runtime.startVoice("server-1", "agent-1");
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "next",
        groupId: "next",
        chunkIndex: 0,
        isLastChunk: true,
      }),
    );
    await vi.waitFor(() => expect(adapter.audioPlayed).toHaveBeenCalledWith("next"));
  });

  it("keeps the thinking tone silent when events arrive during shutdown", async () => {
    const { runtime, engine } = createRuntime();
    runtime.registerSession(createSessionAdapter());
    await runtime.startVoice("server-1", "agent-1");

    const stopping = runtime.stopVoice();
    runtime.onTranscriptionResult("server-1", "hello");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    await stopping;

    expect(runtime.getSnapshot().phase).toBe("disabled");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(engine.play).not.toHaveBeenCalled();
  });

  it("authoritatively stops and suppresses later voice audio", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    await runtime.stopVoice();

    expect(adapter.setVoiceMode).toHaveBeenLastCalledWith(false);
    expect(engine.stopCapture).toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe("disabled");
    expect(runtime.shouldPlayVoiceAudio("server-1")).toBe(false);
  });

  it("releases the microphone and wake lock when the daemon rejects stopping voice mode", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine, deactivateKeepAwake } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    vi.mocked(adapter.setVoiceMode).mockRejectedValue(new Error("socket closed"));

    await expect(runtime.stopVoice()).rejects.toThrow("socket closed");

    expect(engine.stopCapture).toHaveBeenCalled();
    expect(deactivateKeepAwake).toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe("disabled");
  });

  it("rolls daemon voice mode back when capture fails after enabling it", async () => {
    const adapter = createSessionAdapter();
    const engine = createAudioEngineMock();
    vi.mocked(engine.startCapture).mockRejectedValue(new Error("audio focus unavailable"));
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await expect(runtime.startVoice("server-1", "agent-1")).rejects.toThrow(
      "audio focus unavailable",
    );

    expect(adapter.setVoiceMode).toHaveBeenNthCalledWith(1, true, "agent-1");
    expect(adapter.setVoiceMode).toHaveBeenNthCalledWith(2, false);
    expect(runtime.getSnapshot().phase).toBe("disabled");
  });

  it("returns an explicit not-ready error when the adapter is missing", async () => {
    const { runtime } = createRuntime();
    await expect(runtime.startVoice("server-1", "agent-1")).rejects.toThrow(
      "Voice runtime is not ready for host server-1",
    );
  });

  it("resyncs voice mode after connection recovers", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    vi.mocked(adapter.setVoiceMode).mockClear();

    runtime.updateSessionConnection("server-1", false);
    runtime.updateSessionConnection("server-1", true);
    await Promise.resolve();

    expect(adapter.setVoiceMode).toHaveBeenCalledWith(true, "agent-1");
  });

  it("does not emit when the snapshot is unchanged", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");

    const listener = vi.fn();
    const unsubscribe = runtime.subscribe(listener);

    runtime.handleCaptureVolume(0);
    runtime.handleCaptureVolume(0);

    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("reports playback failure instead of acknowledging success and plays the next reply", async () => {
    const adapter = createSessionAdapter();
    const engine = createAudioEngineMock();
    vi.mocked(engine.play).mockRejectedValueOnce(new Error("audio output unavailable"));
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "failed",
        groupId: "failed-group",
        chunkIndex: 0,
        isLastChunk: true,
      }),
    );
    await vi.waitFor(() =>
      expect(adapter.audioPlayed).toHaveBeenCalledWith("failed", "audio output unavailable"),
    );
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "recovered",
        groupId: "recovered-group",
        chunkIndex: 0,
        isLastChunk: true,
      }),
    );
    await vi.waitFor(() => expect(adapter.audioPlayed).toHaveBeenCalledWith("recovered"));
    expect(runtime.getSnapshot().phase).toBe("listening");
    await runtime.destroy();
  });

  it("times out a stalled player, reports failure, and consumes the next reply", async () => {
    const adapter = createSessionAdapter();
    const engine = createAudioEngineMock();
    vi.mocked(engine.play).mockImplementationOnce(() => new Promise(() => {}));
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "stalled",
        groupId: "stalled-group",
        chunkIndex: 0,
        isLastChunk: true,
      }),
    );
    await vi.advanceTimersByTimeAsync(90_000);
    expect(adapter.audioPlayed).toHaveBeenCalledWith("stalled", "Audio playback timed out");
    expect(engine.stop).toHaveBeenCalled();
    expect(engine.clearQueue).toHaveBeenCalled();
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "next",
        groupId: "next-group",
        chunkIndex: 0,
        isLastChunk: true,
      }),
    );
    await vi.waitFor(() => expect(adapter.audioPlayed).toHaveBeenCalledWith("next"));
    await runtime.destroy();
  });

  it("drops stalled playback on reconnect so new audio can play", async () => {
    const adapter = createSessionAdapter();
    const engine = createAudioEngineMock();
    let finishOldPlayback!: (duration: number) => void;
    vi.mocked(engine.play).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOldPlayback = resolve;
        }),
    );
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "stale",
        groupId: "stale-group",
        chunkIndex: 0,
        isLastChunk: false,
      }),
    );
    expect(engine.play).toHaveBeenCalledOnce();

    runtime.updateSessionConnection("server-1", false);
    runtime.updateSessionConnection("server-1", true);
    await vi.waitFor(() => expect(runtime.getSnapshot().isVoiceSwitching).toBe(false));
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "fresh",
        groupId: "fresh-group",
        chunkIndex: 0,
        isLastChunk: true,
      }),
    );
    await vi.waitFor(() => expect(adapter.audioPlayed).toHaveBeenCalledWith("fresh"));
    finishOldPlayback(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(adapter.audioPlayed).toHaveBeenCalledTimes(1);
    expect(engine.stop).toHaveBeenCalled();
    expect(engine.clearQueue).toHaveBeenCalled();
    expect(engine.initialize).toHaveBeenCalledTimes(2);
    await runtime.destroy();
  });

  it("a stopped delayed start never restarts microphone capture", async () => {
    const adapter = createSessionAdapter();
    let acknowledge!: () => void;
    const acknowledgement = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    vi.mocked(adapter.setVoiceMode).mockImplementation(async (enabled, _agentId, input) => {
      if (enabled) await acknowledgement;
      return { attachmentId: input?.attachmentId, generation: "g1" };
    });
    const { runtime, engine } = createRuntime({
      getServerInfo: () => ({ ...createServerInfo(), features: { durableVoiceInputV1: true } }),
    });
    runtime.registerSession(adapter);
    const start = runtime.startVoice("server-1", "agent-1");
    await vi.waitFor(() => expect(adapter.setVoiceMode).toHaveBeenCalledTimes(1));
    const stop = runtime.stopVoice();
    acknowledge();
    await Promise.all([start, stop]);
    expect(engine.startCapture).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().isVoiceMode).toBe(false);
    expect(adapter.setVoiceMode).toHaveBeenLastCalledWith(false, undefined, {
      attachmentId: expect.any(String),
      generation: "g1",
    });
  });

  it("an old host gets no durable attachment, so no receipts are read", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime({
      // No durableVoiceInputV1: the host predates the fork's receipt flow.
      getServerInfo: () => ({ ...createServerInfo(), features: {} }),
    });
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");

    expect(engine.startCapture).toHaveBeenCalled();
    // An incapable host gets no durable transport options or receipt reads.
    expect(adapter.setVoiceMode).toHaveBeenCalledExactlyOnceWith(true, "agent-1");
    expect(adapter.readVoiceInputReceipts).not.toHaveBeenCalled();
    await runtime.destroy();
  });

  it("uses one logical attachment across reconnect and ignores stale transport output", async () => {
    const adapter = createSessionAdapter();
    let generation = "g1";
    vi.mocked(adapter.setVoiceMode).mockImplementation(async (_enabled, _agentId, input) => ({
      attachmentId: input?.attachmentId,
      generation,
    }));
    const { runtime, engine } = createRuntime({
      getServerInfo: () => ({ ...createServerInfo(), features: { durableVoiceInputV1: true } }),
    });
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");
    const firstStart = vi.mocked(adapter.setVoiceMode).mock.calls[0];
    const attachmentId = firstStart?.[2]?.attachmentId;
    expect(attachmentId).toEqual(expect.any(String));
    runtime.handleCapturePcm(new Uint8Array([1, 2]));
    expect(adapter.sendVoiceAudioChunk).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      {
        attachmentId,
        generation: "g1",
      },
    );

    runtime.onTranscriptionResult("server-1", "follow up", {
      attachmentId,
      generation: "g1",
      queued: true,
      messageId: `${attachmentId}:one`,
    });
    expect(runtime.getSnapshot()).toMatchObject({ phase: "listening", lastInputStatus: "queued" });
    generation = "g2";
    runtime.updateSessionConnection("server-1", false);
    vi.mocked(engine.play).mockClear();
    runtime.handleAudioOutput("server-1", {
      ...createAudioPayload({ id: "in-gap", groupId: "in-gap", chunkIndex: 0, isLastChunk: true }),
      attachmentId,
      generation: "g1",
    });
    expect(engine.play).not.toHaveBeenCalled();
    runtime.updateSessionConnection("server-1", true);
    await vi.waitFor(() => expect(adapter.setVoiceMode).toHaveBeenCalledTimes(2));
    expect(vi.mocked(adapter.setVoiceMode).mock.calls[1]?.[2]?.attachmentId).toBe(attachmentId);
    expect(runtime.acceptsVoiceTransport("server-1", { attachmentId, generation: "g1" })).toBe(
      false,
    );
    expect(runtime.acceptsVoiceTransport("server-1", { attachmentId, generation: "g2" })).toBe(
      true,
    );
    vi.mocked(engine.play).mockClear();
    runtime.handleAudioOutput("server-1", {
      ...createAudioPayload({ id: "old", groupId: "old", chunkIndex: 0, isLastChunk: true }),
      attachmentId,
      generation: "g1",
    });
    expect(engine.play).not.toHaveBeenCalled();
    await runtime.stopVoice();
  });

  it("reconciles queued and submitted speech by message id without replaying admission", async () => {
    const adapter = createSessionAdapter();
    vi.mocked(adapter.setVoiceMode).mockImplementation(async (_enabled, _agentId, input) => ({
      attachmentId: input?.attachmentId,
      generation: "g1",
    }));
    const { runtime } = createRuntime({
      getServerInfo: () => ({ ...createServerInfo(), features: { durableVoiceInputV1: true } }),
    });
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");
    const attachmentId = vi.mocked(adapter.setVoiceMode).mock.calls[0]?.[2]?.attachmentId ?? "";
    vi.mocked(adapter.readVoiceInputReceipts).mockResolvedValue({
      items: [
        { messageId: `${attachmentId}:one`, state: "queued", createdAt: "2026-10-02T12:00:00Z" },
      ],
      nextCursor: null,
    });
    runtime.onQueueChanged("server-1", "agent-1");
    await vi.waitFor(() => expect(runtime.getSnapshot().lastInputStatus).toBe("queued"));
    vi.mocked(adapter.readVoiceInputReceipts).mockResolvedValue({
      items: [
        { messageId: `${attachmentId}:one`, state: "submitted", createdAt: "2026-10-02T12:00:00Z" },
      ],
      nextCursor: null,
    });
    runtime.onQueueChanged("server-1", "agent-1");
    await vi.waitFor(() => expect(runtime.getSnapshot().lastInputStatus).toBe("sent"));
    // A replayed transcript for an already-submitted id neither re-queues nor regresses.
    runtime.onTranscriptionResult("server-1", "follow up", {
      attachmentId,
      generation: "g1",
      queued: true,
      messageId: `${attachmentId}:one`,
    });
    expect(runtime.getSnapshot().lastInputStatus).toBe("sent");
    await runtime.stopVoice();
  });
});

describe("voice failure reporting", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Names of the local failure cues the engine was asked to play, in order. */
  function spokenFailureCues(engine: AudioEngine): string[] {
    const kinds: VoiceFailureKind[] = [
      "nothing-recognized",
      "recognition-stalled",
      "recognition-failed",
      "recognition-unavailable",
      "host-disconnected",
      "microphone-lost",
    ];
    const bySize = new Map<number, string>([[createVoiceReconnectedCue().size, "reconnected"]]);
    for (const kind of kinds) bySize.set(createVoiceFailureCue(kind).size, kind);
    return vi.mocked(engine.play).mock.calls.flatMap(([source]) => {
      const name = source.type.includes("rate=12000") ? bySize.get(source.size) : undefined;
      return name ? [name] : [];
    });
  }

  function createCommandRuntime() {
    const adapter = createSessionAdapter();
    vi.mocked(adapter.setVoiceMode).mockResolvedValue({});
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);
    return { runtime, adapter, engine };
  }

  it("says and shows recognition failure and stops uploads instead of failing silently", async () => {
    const { runtime, adapter, engine } = createCommandRuntime();
    await runtime.startVoice("server-1", "agent-1");
    for (let i = 0; i < 5; i++) {
      runtime.onInputError(
        "server-1",
        "Speech recognition failed. Stop and restart voice to reconnect.",
      );
      runtime.onRecognitionIssue("server-1", "failed");
    }
    runtime.handleCapturePcm(new Uint8Array([1, 2]));
    expect(adapter.sendVoiceAudioChunk).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({ failure: "recognition-failed" });
    expect(spokenFailureCues(engine)).toEqual(["recognition-failed"]);
    await runtime.destroy();
  });

  it("says a host disconnect once through flapping and says when it is back", async () => {
    const { runtime, engine } = createCommandRuntime();
    await runtime.startVoice("server-1", "agent-1");
    runtime.onRecognitionIssue("server-1", "nothing_recognized");
    await vi.advanceTimersByTimeAsync(5_000);
    runtime.updateSessionConnection("server-1", false);
    expect(runtime.getSnapshot().failure).toBe("host-disconnected");
    runtime.updateSessionConnection("server-1", true);
    await vi.advanceTimersByTimeAsync(0);
    expect(runtime.getSnapshot().failure).toBeNull();
    for (let i = 0; i < 10; i++) {
      runtime.updateSessionConnection("server-1", false);
      await vi.advanceTimersByTimeAsync(200);
      runtime.updateSessionConnection("server-1", true);
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(spokenFailureCues(engine)).toEqual([
      "nothing-recognized",
      "host-disconnected",
      "reconnected",
    ]);
    await runtime.destroy();
  });

  it("says a missed utterance once and shows it until recognition works again", async () => {
    const { runtime, engine } = createCommandRuntime();
    await runtime.startVoice("server-1", "agent-1");
    runtime.onTranscriptionResult("server-1", "");
    runtime.onRecognitionIssue("server-1", "nothing_recognized");
    runtime.onRecognitionIssue("server-1", "nothing_recognized");
    expect(runtime.getSnapshot()).toMatchObject({
      phase: "listening",
      failure: "nothing-recognized",
    });
    runtime.onTranscriptionResult("server-1", "run the tests");
    expect(runtime.getSnapshot().failure).toBeNull();
    // A repeat inside the re-announce floor stays quiet; an unknown issue is ignored.
    await vi.advanceTimersByTimeAsync(5_000);
    runtime.onRecognitionIssue("server-1", "nothing_recognized");
    runtime.onRecognitionIssue("server-1", "a_future_issue");
    expect(runtime.getSnapshot().failure).toBe("nothing-recognized");
    expect(spokenFailureCues(engine)).toEqual(["nothing-recognized"]);
    await runtime.destroy();
  });

  it("reports an unknown recognition issue kind without speaking it", async () => {
    const { runtime, engine } = createCommandRuntime();
    await runtime.startVoice("server-1", "agent-1");
    runtime.onRecognitionIssue("server-1", "a_future_issue");
    expect(runtime.getSnapshot().failure).toBeNull();
    expect(spokenFailureCues(engine)).toEqual([]);
    await runtime.destroy();
  });

  it("says the microphone was lost before stopping voice, even if the player never settles", async () => {
    const { runtime, engine, adapter } = createCommandRuntime();
    await runtime.startVoice("server-1", "agent-1");
    vi.mocked(engine.play).mockReturnValue(new Promise(() => {}));
    const stopped = runtime.handleMicrophoneLost();
    await vi.advanceTimersByTimeAsync(0);
    expect(spokenFailureCues(engine)).toEqual(["microphone-lost"]);
    expect(engine.stopCapture).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4_000);
    await stopped;
    expect(engine.stopCapture).toHaveBeenCalled();
    expect(adapter.setVoiceMode).toHaveBeenLastCalledWith(false);
    expect(runtime.getSnapshot()).toMatchObject({ isVoiceMode: false, failure: null });
    await runtime.destroy();
  });

  it("says recognition is unavailable when the host cannot start it", async () => {
    const { runtime, engine, adapter } = createCommandRuntime();
    vi.mocked(adapter.setVoiceMode).mockRejectedValueOnce(
      new Error("Local speech models are still downloading (stt_unavailable)"),
    );
    await expect(runtime.startVoice("server-1", "agent-1")).rejects.toThrow("downloading");
    expect(spokenFailureCues(engine)).toEqual(["recognition-unavailable"]);
    expect(runtime.getSnapshot()).toMatchObject({ isVoiceMode: false, failure: null });
    await runtime.destroy();
  });
});
