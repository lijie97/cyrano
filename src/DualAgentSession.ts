import { RealtimeAgent } from './RealtimeAgent';
import { RealtimeSession } from './RealtimeSession';
import type {
  SessionConnectOptions,
  SessionConfig,
  ConnectionStatus,
  Message,
  DualAgentEventMap,
  DualAgentConfig,
} from './types';

type EventCallback<K extends keyof DualAgentEventMap> = (data: DualAgentEventMap[K]) => void;

/**
 * DualAgentSession manages two WebRTC connections that alternate roles
 * to achieve uninterruptible AI speech output.
 * 
 * Flow:
 * 1. A listens (VAD ON), B is muted
 * 2. User speaks → A's VAD triggers → A starts responding
 * 3. Immediately: A mutes (stops listening), B starts listening (VAD ON)
 * 4. A continues speaking (uninterruptible), user can keep talking (B hears it)
 * 5. A finishes → sync message to B
 * 6. B's VAD triggers → B starts responding
 * 7. B mutes, A starts listening
 * 8. ... cycle continues
 */
export class DualAgentSession {
  private agent: RealtimeAgent;
  
  // The two sessions
  private sessionA: RealtimeSession | null = null;
  private sessionB: RealtimeSession | null = null;
  
  // Current role pointers
  private _speaker: RealtimeSession | null = null;
  private _listener: RealtimeSession | null = null;
  
  // State
  private _status: ConnectionStatus = 'disconnected';
  private _round = 0;
  private _isSpeaking = false;
  
  // Event listeners
  private eventListeners: Map<string, Set<Function>> = new Map();

  constructor(agent: RealtimeAgent, _config?: DualAgentConfig) {
    this.agent = agent;
    // Config is reserved for future use
  }

  // ============================================================================
  // Public Getters
  // ============================================================================

  get status(): ConnectionStatus {
    return this._status;
  }

  get isConnected(): boolean {
    return this._status === 'connected';
  }

  get isSpeaking(): boolean {
    return this._isSpeaking;
  }

  get round(): number {
    return this._round;
  }

  get listener(): RealtimeSession | null {
    return this._listener;
  }

  get speaker(): RealtimeSession | null {
    return this._speaker;
  }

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
      // Both sessions start with VAD enabled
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

      this.sessionA = new RealtimeSession(this.agent, sessionConfig, 'A');
      this.sessionB = new RealtimeSession(this.agent, sessionConfig, 'B');

      // Connect A first (will be the initial listener/speaker)
      console.log('[DualAgent] Connecting session A...');
      await this.sessionA.connect({
        ...options,
        enableMicrophone: true,
        enableSpeaker: true,
      });
      
      // Connect B (will be muted initially)
      console.log('[DualAgent] Connecting session B...');
      await this.sessionB.connect({
        ...options,
        enableMicrophone: true,
        enableSpeaker: true,
      });
      
      console.log('[DualAgent] Both sessions connected.');

      // Initial state: A is active (listening + speaking), B is muted
      this._speaker = this.sessionA;
      this._listener = this.sessionB;  // B will start listening when A starts speaking
      this._round = 1;

      // Mute B initially (it will start listening when A starts speaking)
      await this.sessionB.setMicrophone(false);
      this.sessionB.setSpeaker(false);
      
      // Setup event handlers
      this.setupEventHandlers();

      this._status = 'connected';
      this.emit('connection.changed', 'connected');
      this.emit('roles.swapped', {
        round: this._round,
        listener: 'A',  // A is listening initially
        speaker: 'A',   // A will also speak (when VAD triggers)
      });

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
    if (!this._speaker || !this._isSpeaking) {
      return;
    }

    this._speaker.cancelResponse();
    this.emit('speech.interrupted', undefined);
    
    // Don't swap roles on interrupt, just stop speaking
    this._isSpeaking = false;
  }

  sendMessage(content: string): void {
    if (!this._speaker) {
      throw new Error('Not connected');
    }
    this._speaker.sendMessage(content);
  }

  // ============================================================================
  // Event Handling
  // ============================================================================

  on<K extends keyof DualAgentEventMap>(
    event: K,
    callback: EventCallback<K>
  ): () => void {
    if (!this.eventListeners.has(event)) {
      this.eventListeners.set(event, new Set());
    }
    this.eventListeners.get(event)!.add(callback);
    return () => {
      this.eventListeners.get(event)?.delete(callback);
    };
  }

  off<K extends keyof DualAgentEventMap>(
    event: K,
    callback: EventCallback<K>
  ): void {
    this.eventListeners.get(event)?.delete(callback);
  }

  private emit<K extends keyof DualAgentEventMap>(
    event: K,
    data: DualAgentEventMap[K]
  ): void {
    const listeners = this.eventListeners.get(event);
    if (listeners) {
      for (const callback of listeners) {
        try {
          callback(data);
        } catch (error) {
          console.error(`Error in event listener for ${event}:`, error);
        }
      }
    }
  }

  // ============================================================================
  // Private Methods
  // ============================================================================

  private setupEventHandlers(): void {
    if (!this.sessionA || !this.sessionB) return;

    // When speaker STARTS speaking, switch: speaker mutes, listener starts listening (but no VAD)
    const handleSpeechStarted = (session: RealtimeSession) => () => {
      if (session !== this._speaker) return;
      if (this._isSpeaking) return;  // Already handled
      
      console.log('[DualAgent] Speaker started speaking...');
      this._isSpeaking = true;
      this.emit('speech.started', undefined);
      
      // Speaker mutes (stops listening to avoid interruption)
      this._speaker?.setMicrophone(false);
      
      // Listener starts listening BUT with VAD OFF (won't trigger response yet)
      this._listener?.setMicrophone(true);
      this._listener?.setSpeaker(false);
      this._listener?.updateSession({ turnDetection: null });  // Disable VAD
      
      console.log('[DualAgent] Listener now recording (VAD OFF), waiting for speaker to finish...');
    };

    // Handle user transcript from listener
    const handleUserTranscript = (_session: RealtimeSession) => (transcript: string) => {
      // Accept from either session (whoever is currently listening)
      console.log('[DualAgent] User transcript:', transcript);
      this.emit('transcript.user', transcript);
    };

    // Handle user message completion
    const handleUserMessage = (sourceSession: RealtimeSession) => (message: Message) => {
      if (message.type !== 'user') return;
      
      console.log('[DualAgent] User message completed:', message.content);
      this.emit('message.completed', message);
      
      // Sync user message to the other session for context
      const other = sourceSession === this.sessionA ? this.sessionB : this.sessionA;
      other?.injectUserMessage(message.content);
    };

    // Handle assistant message completion (speaker finished speaking)
    const handleAssistantMessage = (session: RealtimeSession) => (message: Message) => {
      if (session !== this._speaker) return;
      if (message.type !== 'assistant') return;

      console.log('[DualAgent] Speaker finished speaking:', message.content);
      this.emit('message.completed', message);
      
      this._isSpeaking = false;
      this.emit('speech.completed', undefined);
      
      // Sync assistant message to listener for context
      this._listener?.injectAssistantMessage(message.content);
      
      // Swap roles: listener becomes speaker, speaker becomes listener
      this.swapRoles();
    };

    // Handle assistant transcript delta
    const handleAssistantTranscript = (session: RealtimeSession) => (transcript: string) => {
      if (session !== this._speaker) return;
      this.emit('transcript.assistant', transcript);
    };

    // Handle errors
    const handleError = (error: Error) => {
      this.emit('error', error);
    };

    // Register handlers
    this.sessionA.on('audio.started', handleSpeechStarted(this.sessionA));
    this.sessionB.on('audio.started', handleSpeechStarted(this.sessionB));
    
    this.sessionA.on('transcript.user', handleUserTranscript(this.sessionA));
    this.sessionB.on('transcript.user', handleUserTranscript(this.sessionB));
    
    this.sessionA.on('message.completed', handleUserMessage(this.sessionA));
    this.sessionB.on('message.completed', handleUserMessage(this.sessionB));
    
    this.sessionA.on('message.completed', handleAssistantMessage(this.sessionA));
    this.sessionB.on('message.completed', handleAssistantMessage(this.sessionB));
    
    this.sessionA.on('transcript.assistant', handleAssistantTranscript(this.sessionA));
    this.sessionB.on('transcript.assistant', handleAssistantTranscript(this.sessionB));
    
    this.sessionA.on('error', handleError);
    this.sessionB.on('error', handleError);
  }

  private async swapRoles(): Promise<void> {
    if (!this.sessionA || !this.sessionB) return;

    // Swap pointers
    const oldSpeaker = this._speaker;
    this._speaker = this._listener;
    this._listener = oldSpeaker;
    
    this._round++;

    const speakerName = this._speaker === this.sessionA ? 'A' : 'B';
    const listenerName = this._listener === this.sessionA ? 'A' : 'B';
    
    console.log(`[DualAgent] Roles swapped. Round ${this._round}`);
    console.log(`[DualAgent] New Speaker: ${speakerName}, New Listener: ${listenerName}`);

    // New speaker: enable VAD, mic and speaker (ready to listen and respond)
    // VAD was disabled while it was listening, now re-enable it
    this._speaker?.updateSession({
      turnDetection: {
        type: 'server_vad',
        threshold: 0.5,
        prefixPaddingMs: 300,
        silenceDurationMs: 500,
      },
    });
    await this._speaker?.setMicrophone(true);
    this._speaker?.setSpeaker(true);
    
    // New listener: mute (will be activated when speaker starts speaking)
    await this._listener?.setMicrophone(false);
    this._listener?.setSpeaker(false);

    console.log(`[DualAgent] New Speaker (${speakerName}) VAD enabled, waiting for user input...`);

    this.emit('roles.swapped', {
      round: this._round,
      listener: listenerName,
      speaker: speakerName,
    });
  }

  private cleanup(): void {
    if (this.sessionA) {
      this.sessionA.disconnect();
      this.sessionA = null;
    }
    if (this.sessionB) {
      this.sessionB.disconnect();
      this.sessionB = null;
    }
    this._listener = null;
    this._speaker = null;
    this._round = 0;
    this._isSpeaking = false;
  }
}
