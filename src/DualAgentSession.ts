import { RealtimeAgent } from './RealtimeAgent';
import { RealtimeSession } from './RealtimeSession';
import type {
  SessionConnectOptions,
  SessionConfig,
  ConnectionStatus,
  Message,
  DualAgentEventMap,
  DualAgentConfig,
  IRealtimeSession,
} from './types';

type EventCallback<K extends keyof DualAgentEventMap> = (data: DualAgentEventMap[K]) => void;

type DualAgentState = 'idle' | 'ai_speaking' | 'transitioning';

/** Factory function for creating session instances. Override for testing. */
export type SessionFactory = (agent: RealtimeAgent, config: SessionConfig, label: string) => IRealtimeSession;

function ts(): string {
  return new Date().toISOString().substring(11, 23);
}

export class DualAgentSession {
  private agent: RealtimeAgent;
  private createSession: SessionFactory;
  
  private sessionA: IRealtimeSession | null = null;
  private sessionB: IRealtimeSession | null = null;
  
  private _speaker: IRealtimeSession | null = null;
  private _listener: IRealtimeSession | null = null;
  
  private _status: ConnectionStatus = 'disconnected';
  private _state: DualAgentState = 'idle';
  private _round = 0;
  private _isSpeaking = false;
  
  private eventListeners: Map<string, Set<Function>> = new Map();

  constructor(agent: RealtimeAgent, _config?: DualAgentConfig, sessionFactory?: SessionFactory) {
    this.agent = agent;
    this.createSession = sessionFactory || ((a, c, l) => new RealtimeSession(a, c, l));
  }

  // ============================================================================
  // Public Getters
  // ============================================================================

  get status(): ConnectionStatus { return this._status; }
  get isConnected(): boolean { return this._status === 'connected'; }
  get isSpeaking(): boolean { return this._isSpeaking; }
  get round(): number { return this._round; }
  get listener(): IRealtimeSession | null { return this._listener; }
  get speaker(): IRealtimeSession | null { return this._speaker; }

  // ============================================================================
  // Connection Management
  // ============================================================================

  async connect(options: SessionConnectOptions = {}): Promise<void> {
    if (this._status !== 'disconnected') {
      throw new Error('DualAgentSession is already connected or connecting');
    }

    this._status = 'connecting';
    this.emit('connection.changed', 'connecting');

    try {
      const sessionConfig: SessionConfig = {
        modalities: ['text', 'audio'],
        inputAudioTranscription: { model: 'whisper-1' },
        turnDetection: {
          type: 'server_vad',
          threshold: 0.5,
          prefixPaddingMs: 300,
          silenceDurationMs: 500,
        },
      };

      // B (Listener) connects with VAD OFF and mic/speaker OFF
      // to prevent it from auto-responding during setup
      const listenerConfig: SessionConfig = {
        ...sessionConfig,
        turnDetection: null,
      };

      this.sessionA = this.createSession(this.agent, sessionConfig, 'A');
      this.sessionB = this.createSession(this.agent, listenerConfig, 'B');

      console.log(`[${ts()}] [DualAgent] Connecting A...`);
      await this.sessionA.connect({ ...options, enableMicrophone: true, enableSpeaker: true });
      
      console.log(`[${ts()}] [DualAgent] Connecting B (VAD OFF, mic OFF, speaker OFF)...`);
      await this.sessionB.connect({ ...options, enableMicrophone: false, enableSpeaker: false });
      
      console.log(`[${ts()}] [DualAgent] Both connected. A=Speaker, B=Listener`);

      // A is Speaker: VAD ON, mic ON, speaker ON (default from connect)
      this._speaker = this.sessionA;
      // B is Listener (standby): VAD OFF, mic OFF, speaker OFF (safe from start)
      this._listener = this.sessionB;
      this._round = 1;
      this._state = 'idle';
      
      this.setupEventHandlers();

      this._status = 'connected';
      this.emit('connection.changed', 'connected');
      this.emit('roles.swapped', { round: this._round, listener: 'B', speaker: 'A' });

    } catch (error) {
      this.cleanup();
      this._status = 'disconnected';
      this.emit('connection.changed', 'disconnected');
      throw error;
    }
  }

  disconnect(): void {
    this.cleanup();
    this._status = 'disconnected';
    this.emit('connection.changed', 'disconnected');
  }

  // ============================================================================
  // User Interaction
  // ============================================================================

  async interrupt(): Promise<void> {
    if (!this._speaker || this._state !== 'ai_speaking') return;

    console.log(`[${ts()}] [DualAgent] Manual interrupt`);
    this._speaker.cancelResponse();
    this._isSpeaking = false;
    this.emit('speech.interrupted', undefined);
    
    // Restore speaker to listening mode
    this._speaker.updateSession({
      turnDetection: { type: 'server_vad', threshold: 0.5, prefixPaddingMs: 300, silenceDurationMs: 500 },
    });
    await this._speaker.setMicrophone(true);
    
    // Listener back to standby
    await this._listener?.setMicrophone(false);
    
    this._state = 'idle';
  }

  sendMessage(content: string): void {
    if (!this._speaker) throw new Error('Not connected');
    if (this._state !== 'idle') {
      console.warn(`[${ts()}] [DualAgent] Cannot send message in state: ${this._state}`);
      return;
    }
    this._speaker.sendMessage(content);
  }

  // ============================================================================
  // Event System
  // ============================================================================

  on<K extends keyof DualAgentEventMap>(event: K, callback: EventCallback<K>): () => void {
    if (!this.eventListeners.has(event)) this.eventListeners.set(event, new Set());
    this.eventListeners.get(event)!.add(callback);
    return () => { this.eventListeners.get(event)?.delete(callback); };
  }

  off<K extends keyof DualAgentEventMap>(event: K, callback: EventCallback<K>): void {
    this.eventListeners.get(event)?.delete(callback);
  }

  private emit<K extends keyof DualAgentEventMap>(event: K, data: DualAgentEventMap[K]): void {
    const listeners = this.eventListeners.get(event);
    if (listeners) {
      for (const cb of listeners) {
        try { cb(data); } catch (e) { console.error(`Event listener error (${event}):`, e); }
      }
    }
  }

  // ============================================================================
  // Private: Event Handlers
  // ============================================================================

  private setupEventHandlers(): void {
    if (!this.sessionA || !this.sessionB) return;

    // ---- response.created → AI begins generating ----
    const handleResponseStarted = (session: IRealtimeSession) => () => {
      if (session !== this._speaker) {
        console.log(`[${ts()}] [DualAgent] response.started from ${session.label} (not speaker), skip`);
        return;
      }
      if (this._state !== 'idle') {
        console.log(`[${ts()}] [DualAgent] response.started but state=${this._state}, skip`);
        return;
      }
      
      console.log(`[${ts()}] [DualAgent] ⚡ AI speaking on ${session.label}`);
      this._state = 'ai_speaking';
      this._isSpeaking = true;
      this.emit('speech.started', undefined);
      
      // Speaker: VAD OFF + mic OFF + clear buffer
      // ALL THREE are needed to prevent server-side barge-in:
      //   - VAD OFF: tells server to stop auto-detecting speech → no barge-in
      //   - mic OFF: stops sending audio to server
      //   - clear buffer: removes any residual audio already buffered on server
      this._speaker?.updateSession({ turnDetection: null });
      this._speaker?.setMicrophone(false);
      this._speaker?.clearAudioBuffer();
      console.log(`[${ts()}] [DualAgent]   Speaker ${session.label}: VAD OFF, mic OFF, buffer cleared`);
      
      // Listener: clear old buffer, mic ON but VAD OFF (recording mode)
      // Mic stays ON so user speech is streamed to the server and browser
      // echo cancellation stays active. VAD stays OFF to prevent auto-responding.
      // The buffer will be cleared before VAD is enabled after swap.
      this._listener?.clearAudioBuffer();
      this._listener?.setMicrophone(true);
      this._listener?.updateSession({ turnDetection: null });
      console.log(`[${ts()}] [DualAgent]   Listener ${this._listener?.label}: buffer cleared, mic ON, VAD OFF (recording)`);
      
      // IMPORTANT: Do NOT mute the listener's speaker output!
      // The listener was the old speaker — its audio element may still be
      // playing buffered WebRTC audio. Let it finish naturally.
    };

    // ---- response.done (non-function-call) → AI finished generating ----
    const handleResponseCompleted = (session: IRealtimeSession) => () => {
      if (session !== this._speaker) {
        console.log(`[${ts()}] [DualAgent] response.completed from ${session.label} (not speaker), skip`);
        return;
      }
      if (this._state !== 'ai_speaking') {
        console.log(`[${ts()}] [DualAgent] response.completed but state=${this._state}, skip`);
        return;
      }
      
      console.log(`[${ts()}] [DualAgent] ✅ AI done generating on ${session.label} → swap`);
      this._isSpeaking = false;
      this.emit('speech.completed', undefined);
      this.swapRoles();
    };

    // ---- Message sync ----
    const handleAssistantMessage = (session: IRealtimeSession) => (message: Message) => {
      if (session !== this._speaker || message.type !== 'assistant') return;
      console.log(`[${ts()}] [DualAgent] 💬 Assistant: "${message.content?.substring(0, 80)}..."`);
      this.emit('message.completed', message);
      this._listener?.injectAssistantMessage(message.content);
    };

    const handleUserMessage = (source: IRealtimeSession) => (message: Message) => {
      if (message.type !== 'user') return;
      console.log(`[${ts()}] [DualAgent] 🗣️ User (${source.label}): "${message.content?.substring(0, 80)}"`);
      this.emit('message.completed', message);
      const other = source === this.sessionA ? this.sessionB : this.sessionA;
      other?.injectUserMessage(message.content);
    };

    // ---- response.cancelled → response was interrupted/cancelled ----
    const handleResponseCancelled = (session: IRealtimeSession) => (info: { status: string; reason?: string }) => {
      if (session !== this._speaker) return;
      
      console.warn(`[${ts()}] [DualAgent] ⚠️ Response CANCELLED on ${session.label}: status=${info.status} reason=${info.reason}`);
      
      if (this._state === 'ai_speaking') {
        // AI was speaking but got cut off by the server (e.g. residual VAD trigger)
        // Reset back to idle — re-enable speaker VAD + mic so user can speak again
        this._state = 'idle';
        this._isSpeaking = false;
        
        // Re-enable VAD first (was disabled in handleResponseStarted), then mic
        this._speaker?.updateSession({
          turnDetection: { type: 'server_vad', threshold: 0.5, prefixPaddingMs: 300, silenceDurationMs: 500 },
        });
        this._speaker?.clearAudioBuffer();
        this._speaker?.setMicrophone(true);
        
        // Listener back to standby
        this._listener?.setMicrophone(false);
        
        console.log(`[${ts()}] [DualAgent]   Reset to idle. Speaker ${session.label}: VAD ON, mic ON`);
        this.emit('speech.interrupted', undefined);
      }
    };

    const handleUserTranscript = () => (transcript: string) => {
      this.emit('transcript.user', transcript);
    };
    const handleAssistantTranscript = (session: IRealtimeSession) => (transcript: string) => {
      if (session !== this._speaker) return;
      this.emit('transcript.assistant', transcript);
    };
    const handleError = (error: Error) => {
      console.error(`[${ts()}] [DualAgent] ❌`, error.message);
      this.emit('error', error);
    };

    for (const s of [this.sessionA, this.sessionB]) {
      s.on('response.started', handleResponseStarted(s));
      s.on('response.completed', handleResponseCompleted(s));
      s.on('response.cancelled', handleResponseCancelled(s));
      s.on('message.completed', handleAssistantMessage(s));
      s.on('message.completed', handleUserMessage(s));
      s.on('transcript.user', handleUserTranscript());
      s.on('transcript.assistant', handleAssistantTranscript(s));
      s.on('error', handleError);
    }
  }

  // ============================================================================
  // Private: Role Swap
  // ============================================================================

  /** Timeout handle for the delayed VAD enablement fallback */
  private _vadEnableTimeout: ReturnType<typeof setTimeout> | null = null;
  /** Cleanup function for the playback.stopped listener */
  private _playbackStoppedCleanup: (() => void) | null = null;

  private async swapRoles(): Promise<void> {
    if (!this.sessionA || !this.sessionB) return;

    this._state = 'transitioning';
    console.log(`[${ts()}] [DualAgent] 🔄 Swap starting`);

    // Cancel any pending VAD enablement from a previous swap
    this.cancelPendingVADEnable();

    // ── Step 1: Swap pointers ──
    // IMPORTANT: Do NOT clear listener's buffer yet! The listener may have
    // recorded user speech during the AI's response (speak-while-listen).
    const oldSpeaker = this._speaker;
    const oldListener = this._listener;
    this._speaker = oldListener;
    this._listener = oldSpeaker;
    this._round++;

    const speakerName = this._speaker === this.sessionA ? 'A' : 'B';
    const listenerName = this._listener === this.sessionA ? 'A' : 'B';

    // ── Step 2: New Speaker — check if it has buffered audio from recording ──
    // The new speaker (old listener) may have recorded user speech while
    // the old speaker was talking. We need to commit and process this audio.
    await this._speaker?.setMicrophone(true);
    this._speaker?.setSpeaker(true);
    console.log(`[${ts()}] [DualAgent]   New Speaker ${speakerName}: mic ON, speaker ON`);
    
    // Commit any buffered audio from recording phase, then trigger response
    // This enables "speak-while-listen" — audio recorded during AI speech
    // gets processed now. We must trigger response explicitly since VAD is off.
    console.log(`[${ts()}] [DualAgent]   New Speaker ${speakerName}: committing buffered audio & triggering response...`);
    this._speaker?.commitAudioBuffer();
    this._speaker?.triggerResponse();
    
    // ── Step 3: New Listener (old Speaker) — mic OFF, keep speaker ON ──
    // Don't mute speaker — old audio may still be playing.
    this._listener?.clearAudioBuffer();
    await this._listener?.setMicrophone(false);
    console.log(`[${ts()}] [DualAgent]   New Listener ${listenerName}: buffer cleared, mic OFF`);

    this._state = 'idle';

    console.log(`[${ts()}] [DualAgent] 🔄 Round ${this._round}: Speaker=${speakerName} Listener=${listenerName}`);
    this.emit('roles.swapped', { round: this._round, listener: listenerName, speaker: speakerName });

    // ── Step 4: Wait for old Speaker's audio to finish, then enable VAD ──
    // This prevents echo from old playback triggering false VAD detections.
    // Also, the new speaker may start responding to the committed audio first.
    this.scheduleVADEnable(speakerName);
  }

  /**
   * Enable VAD on the current speaker after the old speaker's audio stops playing.
   * Uses output_audio_buffer.stopped event with a fallback timeout.
   */
  private scheduleVADEnable(speakerName: string): void {
    const VAD_ENABLE_FALLBACK_MS = 4000; // Max wait time before enabling VAD anyway
    const speakerAtScheduleTime = this._speaker;

    const enableVAD = (reason: string) => {
      this.cancelPendingVADEnable();

      // Guard: only enable if speaker hasn't changed since we scheduled this
      if (this._speaker !== speakerAtScheduleTime) {
        console.log(`[${ts()}] [DualAgent]   VAD enable skipped — speaker changed`);
        return;
      }
      if (this._state !== 'idle') {
        console.log(`[${ts()}] [DualAgent]   VAD enable skipped — state=${this._state}`);
        return;
      }

      // Clear buffer to discard accumulated echo, then enable VAD.
      // Mic is already ON from swapRoles — no need to enable it again.
      this._speaker?.clearAudioBuffer();
      this._speaker?.updateSession({
        turnDetection: { type: 'server_vad', threshold: 0.5, prefixPaddingMs: 300, silenceDurationMs: 500 },
      });
      console.log(`[${ts()}] [DualAgent]   🎙️ Speaker ${speakerName}: buffer cleared, VAD ON (${reason})`);
    };

    // Listen for playback.stopped on the OLD speaker (now the listener)
    if (this._listener) {
      this._playbackStoppedCleanup = this._listener.on('playback.stopped', () => {
        console.log(`[${ts()}] [DualAgent]   Old speaker audio finished playing`);
        enableVAD('old audio finished');
      });
    }

    // Fallback: enable VAD after timeout even if playback.stopped doesn't fire
    this._vadEnableTimeout = setTimeout(() => {
      console.log(`[${ts()}] [DualAgent]   VAD enable fallback — ${VAD_ENABLE_FALLBACK_MS}ms elapsed`);
      enableVAD('fallback timeout');
    }, VAD_ENABLE_FALLBACK_MS);
  }

  private cancelPendingVADEnable(): void {
    if (this._vadEnableTimeout) {
      clearTimeout(this._vadEnableTimeout);
      this._vadEnableTimeout = null;
    }
    if (this._playbackStoppedCleanup) {
      this._playbackStoppedCleanup();
      this._playbackStoppedCleanup = null;
    }
  }

  // ============================================================================
  // Private: Cleanup
  // ============================================================================

  private cleanup(): void {
    this.cancelPendingVADEnable();
    if (this.sessionA) { this.sessionA.disconnect(); this.sessionA = null; }
    if (this.sessionB) { this.sessionB.disconnect(); this.sessionB = null; }
    this._listener = null;
    this._speaker = null;
    this._round = 0;
    this._isSpeaking = false;
    this._state = 'idle';
  }
}
