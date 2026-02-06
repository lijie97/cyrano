import { RealtimeAgent } from './RealtimeAgent';
import type {
  SessionConnectOptions,
  SessionConfig,
  ConnectionStatus,
  Message,
  SessionEventMap,
  SessionInfo,
  RealtimeServerEvent,
  SessionCreatedEvent,
  ResponseAudioTranscriptDeltaEvent,
  ResponseAudioTranscriptDoneEvent,
  InputAudioTranscriptionCompletedEvent,
  ResponseDoneEvent,
  ErrorEvent,
} from './types';

type EventCallback<K extends keyof SessionEventMap> = (data: SessionEventMap[K]) => void;

/**
 * RealtimeSession manages a WebRTC connection to OpenAI's Realtime API.
 * 
 * @example
 * ```typescript
 * const agent = new RealtimeAgent({
 *   name: "Assistant",
 *   instructions: "You are a helpful assistant.",
 * });
 * 
 * const session = new RealtimeSession(agent);
 * 
 * session.on('message.completed', (message) => {
 *   console.log(`${message.type}: ${message.content}`);
 * });
 * 
 * await session.connect({ apiKey: "sk-..." });
 * ```
 */
export class RealtimeSession {
  private agent: RealtimeAgent;
  private config: SessionConfig;
  private _label: string;
  
  // Connection state
  private _status: ConnectionStatus = 'disconnected';
  private peerConnection: RTCPeerConnection | null = null;
  private dataChannel: RTCDataChannel | null = null;
  
  // Audio state
  private audioStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private remoteAudioElement: HTMLAudioElement | null = null;
  private _analyserNode: AnalyserNode | null = null;
  private _isMicrophoneEnabled = false;
  private _isSpeakerEnabled = true;
  
  // Message state
  private messages: Message[] = [];
  private currentMessageId = '';
  private currentMessageContent = '';
  private messageCounter = 0;
  
  // Event listeners
  private eventListeners: Map<string, Set<Function>> = new Map();

  constructor(agent: RealtimeAgent, config?: SessionConfig, label?: string) {
    this.agent = agent;
    this._label = label || '';
    this.config = {
      modalities: ['text', 'audio'],
      inputAudioTranscription: { model: 'whisper-1' },
      turnDetection: {
        type: 'server_vad',
        threshold: 0.5,
        prefixPaddingMs: 300,
        silenceDurationMs: 500,
      },
      toolChoice: 'auto',
      ...config,
    };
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

  get label(): string {
    return this._label;
  }

  /** Helper for logging with session label */
  private get logPrefix(): string {
    return this._label ? `[Cyrano:${this._label}]` : '[Cyrano]';
  }

  get isMicrophoneEnabled(): boolean {
    return this._isMicrophoneEnabled;
  }

  get isSpeakerEnabled(): boolean {
    return this._isSpeakerEnabled;
  }

  get analyserNode(): AnalyserNode | null {
    return this._analyserNode;
  }

  get audioElement(): HTMLAudioElement | null {
    return this.remoteAudioElement;
  }

  // ============================================================================
  // Connection Management
  // ============================================================================

  /**
   * Connect to the OpenAI Realtime API
   */
  async connect(options: SessionConnectOptions = {}): Promise<void> {
    if (this._status !== 'disconnected') {
      throw new Error('Session is already connected or connecting');
    }

    this._status = 'connecting';
    this.emit('connection.changed', 'connecting');

    try {
      // Initialize audio
      await this.initAudio(options.enableMicrophone ?? true);

      // Create audio element for remote audio
      this.remoteAudioElement = document.createElement('audio');
      this.remoteAudioElement.autoplay = true;
      this.remoteAudioElement.muted = false;

      // Get API token
      const token = await this.getToken(options);

      // Create peer connection
      this.peerConnection = new RTCPeerConnection();

      // Handle remote audio track
      this.peerConnection.ontrack = (event) => {
        console.log('[Cyrano] ontrack event received:', event.track.kind);
        if (event.streams[0] && this.remoteAudioElement) {
          console.log('[Cyrano] Setting audio srcObject');
          this.remoteAudioElement.srcObject = event.streams[0];
          
          // Try to play immediately
          this.remoteAudioElement.play()
            .then(() => {
              console.log('[Cyrano] Audio playback started successfully');
            })
            .catch((err) => {
              console.warn('[Cyrano] Audio autoplay blocked:', err.message);
            });
          
          this.emit('audio.started', undefined);
        }
      };

      // Add local audio tracks
      if (this.audioStream) {
        for (const track of this.audioStream.getTracks()) {
          this.peerConnection.addTrack(track, this.audioStream);
        }
      }

      // Create data channel for messages
      this.dataChannel = this.peerConnection.createDataChannel('oai-events');
      this.setupDataChannel();

      // Create and send offer
      const offer = await this.peerConnection.createOffer();
      await this.peerConnection.setLocalDescription(offer);

      // Connect to OpenAI
      const model = this.agent.model || 'gpt-realtime';
      const response = await fetch(`https://api.openai.com/v1/realtime?model=${model}`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/sdp',
        },
        body: offer.sdp,
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error('[Cyrano] Connection error:', response.status, errorText);
        throw new Error(`Connection failed: ${response.status} ${response.statusText} - ${errorText}`);
      }

      // Set remote description
      const answerSdp = await response.text();
      await this.peerConnection.setRemoteDescription({
        type: 'answer',
        sdp: answerSdp,
      });

      // Enable speaker if requested
      this._isSpeakerEnabled = options.enableSpeaker ?? true;

      // Wait for data channel to open
      await this.waitForDataChannel();

    } catch (error) {
      this.cleanup();
      this._status = 'disconnected';
      this.emit('connection.changed', 'disconnected');
      throw error;
    }
  }

  /**
   * Wait for the data channel to open
   */
  private waitForDataChannel(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.dataChannel) {
        reject(new Error('No data channel'));
        return;
      }

      if (this.dataChannel.readyState === 'open') {
        resolve();
        return;
      }

      const timeout = setTimeout(() => {
        reject(new Error('Data channel open timeout'));
      }, 10000);

      const onOpen = () => {
        clearTimeout(timeout);
        resolve();
      };

      const onError = (error: Event) => {
        clearTimeout(timeout);
        reject(new Error(`Data channel error: ${error}`));
      };

      this.dataChannel.addEventListener('open', onOpen, { once: true });
      this.dataChannel.addEventListener('error', onError, { once: true });
    });
  }

  /**
   * Disconnect from the session
   */
  disconnect(): void {
    this.cleanup();
    this._status = 'disconnected';
    this.emit('connection.changed', 'disconnected');
  }

  // ============================================================================
  // Audio Control
  // ============================================================================

  /**
   * Enable or disable the microphone
   */
  async setMicrophone(enabled: boolean): Promise<void> {
    if (!this.peerConnection) {
      throw new Error('Not connected');
    }

    if (enabled && !this.audioStream) {
      await this.initAudio(true);
    }
    
    const stream = this.audioStream;
    if (stream) {
      if (enabled && this.peerConnection) {
        // Add tracks if newly initialized
        const senders = this.peerConnection.getSenders();
        const hasAudioSender = senders.some(s => s.track?.kind === 'audio');
        if (!hasAudioSender) {
          for (const track of stream.getTracks()) {
            this.peerConnection.addTrack(track, stream);
          }
        }
      }
      // Enable/disable tracks
      for (const track of stream.getTracks()) {
        track.enabled = enabled;
      }
    }

    this._isMicrophoneEnabled = enabled;
  }

  /**
   * Toggle microphone on/off
   */
  async toggleMicrophone(): Promise<boolean> {
    await this.setMicrophone(!this._isMicrophoneEnabled);
    return this._isMicrophoneEnabled;
  }

  /**
   * Enable or disable speaker output
   */
  setSpeaker(enabled: boolean): void {
    this._isSpeakerEnabled = enabled;
    if (this.remoteAudioElement) {
      this.remoteAudioElement.muted = !enabled;
    }
  }

  /**
   * Toggle speaker on/off
   */
  toggleSpeaker(): boolean {
    this.setSpeaker(!this._isSpeakerEnabled);
    return this._isSpeakerEnabled;
  }

  // ============================================================================
  // Messaging
  // ============================================================================

  /**
   * Send a text message
   */
  sendMessage(content: string): void {
    if (!this.isConnected || !this.dataChannel) {
      throw new Error('Not connected');
    }

    console.log('[Cyrano] Sending message:', content);

    const event = {
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: content,
          },
        ],
      },
    };

    this.dataChannel.send(JSON.stringify(event));
    console.log('[Cyrano] Sent conversation.item.create');

    // Also trigger a response with modalities
    const responseEvent = {
      type: 'response.create',
      response: {
        modalities: this.config.modalities || ['text', 'audio'],
      },
    };
    this.dataChannel.send(JSON.stringify(responseEvent));
    console.log('[Cyrano] Sent response.create with modalities:', responseEvent);
  }

  /**
   * Update session configuration
   */
  updateSession(config: Partial<SessionConfig>): void {
    if (!this.isConnected || !this.dataChannel) {
      throw new Error('Not connected');
    }

    Object.assign(this.config, config);
    this.sendSessionUpdate();
  }

  /**
   * Cancel the current response (stops AI from speaking)
   */
  cancelResponse(): void {
    if (!this.isConnected || !this.dataChannel) {
      return;
    }

    console.log('[Cyrano] Cancelling current response');

    const event = {
      type: 'response.cancel',
    };

    this.dataChannel.send(JSON.stringify(event));
  }

  /**
   * Inject an assistant message into the conversation history.
   * This is used for synchronizing context between dual sessions.
   */
  injectAssistantMessage(content: string): void {
    if (!this.isConnected || !this.dataChannel) {
      throw new Error('Not connected');
    }

    console.log('[Cyrano] Injecting assistant message:', content);

    const event = {
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: content,
          },
        ],
      },
    };

    this.dataChannel.send(JSON.stringify(event));
  }

  /**
   * Inject a user message into the conversation history without triggering a response.
   * This is used for synchronizing context between dual sessions.
   */
  injectUserMessage(content: string): void {
    if (!this.isConnected || !this.dataChannel) {
      throw new Error('Not connected');
    }

    console.log('[Cyrano] Injecting user message:', content);

    const event = {
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: content,
          },
        ],
      },
    };

    this.dataChannel.send(JSON.stringify(event));
    // Note: We don't trigger response.create here, just inject the context
  }

  // ============================================================================
  // Event Handling
  // ============================================================================

  /**
   * Subscribe to session events
   */
  on<K extends keyof SessionEventMap>(
    event: K,
    callback: EventCallback<K>
  ): () => void {
    if (!this.eventListeners.has(event)) {
      this.eventListeners.set(event, new Set());
    }
    this.eventListeners.get(event)!.add(callback);

    // Return unsubscribe function
    return () => {
      this.eventListeners.get(event)?.delete(callback);
    };
  }

  /**
   * Remove an event listener
   */
  off<K extends keyof SessionEventMap>(
    event: K,
    callback: EventCallback<K>
  ): void {
    this.eventListeners.get(event)?.delete(callback);
  }

  private emit<K extends keyof SessionEventMap>(
    event: K,
    data: SessionEventMap[K]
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

  private async getToken(options: SessionConnectOptions): Promise<string> {
    // Direct API key
    if (options.apiKey) {
      return options.apiKey;
    }

    // Fetch from token endpoint
    if (options.tokenEndpoint) {
      const response = await fetch(options.tokenEndpoint, {
        method: 'GET',
        headers: options.tokenHeaders,
      });

      if (!response.ok) {
        throw new Error(`Failed to fetch token: ${response.status}`);
      }

      const data = await response.json();
      return data.token ?? data.access_token ?? data;
    }

    throw new Error('No API key or token endpoint provided');
  }

  private async initAudio(enableMicrophone: boolean): Promise<void> {
    if (!enableMicrophone) {
      this._isMicrophoneEnabled = false;
      return;
    }

    try {
      this.audioStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      // Create audio context and analyser for visualization
      this.audioContext = new AudioContext();
      const analyser = this.audioContext.createAnalyser();
      analyser.fftSize = 2048;

      const source = this.audioContext.createMediaStreamSource(this.audioStream);
      source.connect(analyser);
      this._analyserNode = analyser;

      this._isMicrophoneEnabled = true;
    } catch (error: any) {
      if (error.name === 'NotAllowedError') {
        throw new Error('Microphone permission denied');
      } else if (error.name === 'NotFoundError') {
        throw new Error('No microphone found');
      }
      throw error;
    }
  }

  private setupDataChannel(): void {
    if (!this.dataChannel) return;

    this.dataChannel.onopen = () => {
      console.log('[Cyrano] Data channel opened');
      this._status = 'connected';
      this.emit('connection.changed', 'connected');
      
      // Send initial session configuration
      this.sendSessionUpdate();
    };

    this.dataChannel.onclose = () => {
      this._status = 'disconnected';
      this.emit('connection.changed', 'disconnected');
    };

    this.dataChannel.onerror = (error) => {
      this.emit('error', new Error(`Data channel error: ${error}`));
    };

    this.dataChannel.onmessage = (event) => {
      this.handleServerEvent(event.data);
    };
  }

  private sendSessionUpdate(): void {
    if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
      return;
    }

    const event = {
      type: 'session.update',
      session: {
        modalities: this.config.modalities,
        instructions: this.agent.instructions,
        voice: this.agent.voice,
        input_audio_transcription: this.config.inputAudioTranscription,
        turn_detection: this.config.turnDetection ? {
          type: this.config.turnDetection.type,
          threshold: this.config.turnDetection.threshold,
          prefix_padding_ms: this.config.turnDetection.prefixPaddingMs,
          silence_duration_ms: this.config.turnDetection.silenceDurationMs,
          eagerness: this.config.turnDetection.eagerness,
        } : null,
        tools: this.agent.getToolsForAPI(),
        tool_choice: this.config.toolChoice,
        temperature: this.agent.temperature,
      },
    };

    console.log('[Cyrano] Sending session.update:', event);
    this.dataChannel.send(JSON.stringify(event));
  }

  private handleServerEvent(eventData: string): void {
    try {
      const event = JSON.parse(eventData) as RealtimeServerEvent;
      console.log(`${this.logPrefix} Server event:`, event.type, event);
      
      switch (event.type) {
        case 'session.created':
          this.handleSessionCreated(event as SessionCreatedEvent);
          break;

        case 'session.updated':
          this.handleSessionUpdated(event as SessionCreatedEvent);
          break;

        case 'response.audio_transcript.delta':
          this.handleTranscriptDelta(event as ResponseAudioTranscriptDeltaEvent);
          break;

        case 'response.audio_transcript.done':
          this.handleTranscriptDone(event as ResponseAudioTranscriptDoneEvent);
          break;

        case 'conversation.item.input_audio_transcription.completed':
          this.handleUserTranscript(event as InputAudioTranscriptionCompletedEvent);
          break;

        case 'response.done':
          this.handleResponseDone(event as ResponseDoneEvent);
          break;

        case 'error':
          this.handleError(event as ErrorEvent);
          break;
      }
    } catch (error) {
      console.error('Failed to parse server event:', error);
    }
  }

  private handleSessionCreated(event: SessionCreatedEvent): void {
    const info: SessionInfo = {
      id: event.session.id,
      model: event.session.model,
      voice: event.session.voice,
      modalities: event.session.modalities,
      instructions: event.session.instructions,
    };
    this.emit('session.created', info);
  }

  private handleSessionUpdated(event: SessionCreatedEvent): void {
    const info: SessionInfo = {
      id: event.session.id,
      model: event.session.model,
      voice: event.session.voice,
      modalities: event.session.modalities,
      instructions: event.session.instructions,
    };
    this.emit('session.updated', info);
  }

  private handleTranscriptDelta(event: ResponseAudioTranscriptDeltaEvent): void {
    if (!this.currentMessageId) {
      this.currentMessageId = `msg_${++this.messageCounter}`;
      this.currentMessageContent = '';
    }

    this.currentMessageContent += event.delta;
    this.emit('message.delta', {
      id: this.currentMessageId,
      delta: event.delta,
    });
    this.emit('transcript.assistant', this.currentMessageContent);
  }

  private handleTranscriptDone(event: ResponseAudioTranscriptDoneEvent): void {
    const message: Message = {
      id: this.currentMessageId || `msg_${++this.messageCounter}`,
      type: 'assistant',
      content: event.transcript || this.currentMessageContent,
      timestamp: new Date(),
    };

    this.messages.push(message);
    this.emit('message.completed', message);

    // Reset state
    this.currentMessageId = '';
    this.currentMessageContent = '';
  }

  private handleUserTranscript(event: InputAudioTranscriptionCompletedEvent): void {
    if (event.transcript) {
      const message: Message = {
        id: `msg_${++this.messageCounter}`,
        type: 'user',
        content: event.transcript,
        timestamp: new Date(),
      };

      this.messages.push(message);
      this.emit('message.completed', message);
      this.emit('transcript.user', event.transcript);
    }
  }

  private async handleResponseDone(event: ResponseDoneEvent): Promise<void> {
    const output = event.response?.output?.[0];
    
    // Check if this is a function call
    if (output?.type === 'function_call' && output.name && output.call_id) {
      const functionName = output.name;
      const callId = output.call_id;
      
      try {
        const args = output.arguments ? JSON.parse(output.arguments) : {};
        
        this.emit('function.called', {
          name: functionName,
          arguments: args,
          callId,
        });

        // Execute the function
        const result = await this.agent.executeTool(functionName, args);
        const resultString = typeof result === 'string' ? result : JSON.stringify(result);

        this.emit('function.completed', {
          name: functionName,
          result,
          callId,
        });

        // Send result back
        this.sendFunctionResult(callId, resultString);
      } catch (error: any) {
        console.error(`Function execution failed: ${error.message}`);
        this.sendFunctionResult(callId, JSON.stringify({ error: error.message }));
      }
    }
  }

  private sendFunctionResult(callId: string, result: string): void {
    if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
      return;
    }

    // Send function result
    const resultEvent = {
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: result,
      },
    };
    this.dataChannel.send(JSON.stringify(resultEvent));

    // Trigger response generation
    this.dataChannel.send(JSON.stringify({
      type: 'response.create',
    }));
  }

  private handleError(event: ErrorEvent): void {
    const error = new Error(event.error?.message || 'Unknown error');
    this.emit('error', error);
  }

  private cleanup(): void {
    if (this.dataChannel) {
      this.dataChannel.close();
      this.dataChannel = null;
    }

    if (this.peerConnection) {
      this.peerConnection.close();
      this.peerConnection = null;
    }

    if (this.audioStream) {
      for (const track of this.audioStream.getTracks()) {
        track.stop();
      }
      this.audioStream = null;
    }

    if (this.audioContext) {
      this.audioContext.close();
      this.audioContext = null;
    }

    if (this._analyserNode) {
      this._analyserNode.disconnect();
      this._analyserNode = null;
    }

    if (this.remoteAudioElement) {
      this.remoteAudioElement.srcObject = null;
      this.remoteAudioElement = null;
    }

    this._isMicrophoneEnabled = false;
    this.messages = [];
    this.currentMessageId = '';
    this.currentMessageContent = '';
  }
}
