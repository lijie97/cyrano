/**
 * Core types for Cyrano voice agent framework
 */

// ============================================================================
// Agent Configuration
// ============================================================================

export interface RealtimeAgentConfig {
  /** The name of the agent */
  name: string;
  /** System instructions for the agent */
  instructions: string;
  /** Voice to use for audio output */
  voice?: Voice;
  /** Model to use */
  model?: string;
  /** Temperature for response generation (0-1) */
  temperature?: number;
  /** Tools/functions available to the agent */
  tools?: FunctionTool[];
}

export type Voice = 'alloy' | 'echo' | 'fable' | 'onyx' | 'nova' | 'shimmer';

// ============================================================================
// Session Configuration
// ============================================================================

export interface SessionConnectOptions {
  /** OpenAI API key for direct browser connection */
  apiKey?: string;
  /** Custom token endpoint URL (for server-side token generation) */
  tokenEndpoint?: string;
  /** Custom headers for token request */
  tokenHeaders?: Record<string, string>;
  /** Enable microphone input on connect */
  enableMicrophone?: boolean;
  /** Enable speaker output on connect */
  enableSpeaker?: boolean;
}

export interface SessionConfig {
  /** Modalities to use */
  modalities?: Modality[];
  /** Input audio transcription settings */
  inputAudioTranscription?: {
    model: string;
  };
  /** Turn detection settings */
  turnDetection?: TurnDetection | null;
  /** Tool choice strategy */
  toolChoice?: 'auto' | 'required' | 'none';
}

export type Modality = 'text' | 'audio';

export interface TurnDetection {
  type: 'server_vad' | 'semantic_vad';
  threshold?: number;
  prefixPaddingMs?: number;
  silenceDurationMs?: number;
  eagerness?: 'low' | 'medium' | 'high' | 'auto';
}

// ============================================================================
// Function Tools
// ============================================================================

export interface FunctionTool {
  type: 'function';
  name: string;
  description: string;
  parameters: FunctionParameters;
  /** The callback function to execute */
  handler?: FunctionHandler;
}

export interface FunctionParameters {
  type: 'object';
  properties: Record<string, ParameterDefinition>;
  required?: string[];
}

export interface ParameterDefinition {
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  description?: string;
  enum?: string[];
}

export type FunctionHandler = (...args: any[]) => any | Promise<any>;

// ============================================================================
// Events
// ============================================================================

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected';

export interface Message {
  id: string;
  type: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: Date;
}

// ============================================================================
// IRealtimeSession Interface (for testing / dependency injection)
// ============================================================================

export interface IRealtimeSession {
  readonly label: string;
  readonly isMicrophoneEnabled: boolean;
  readonly isSpeakerEnabled: boolean;
  connect(options: SessionConnectOptions): Promise<void>;
  disconnect(): void;
  setMicrophone(enabled: boolean): Promise<void>;
  setSpeaker(enabled: boolean): void;
  clearAudioBuffer(): void;
  commitAudioBuffer(): void;
  triggerResponse(): void;
  updateSession(config: Partial<SessionConfig>): void;
  cancelResponse(): void;
  injectAssistantMessage(content: string): void;
  injectUserMessage(content: string): void;
  sendMessage(content: string): void;
  on<K extends keyof SessionEventMap>(event: K, cb: (data: SessionEventMap[K]) => void): () => void;
}

export interface SessionEventMap {
  'connection.changed': ConnectionStatus;
  'message.created': Message;
  'message.delta': { id: string; delta: string };
  'message.completed': Message;
  'audio.started': void;
  'audio.stopped': void;
  /** Fires when response.created is received (AI begins generating a response) */
  'response.started': void;
  /** Fires when response.done is received with status=completed (AI finished normally) */
  'response.completed': void;
  /** Fires when response.done is received with status=cancelled/incomplete/failed */
  'response.cancelled': { status: string; reason?: string };
  /** Fires when output_audio_buffer.stopped is received (audio finished playing) */
  'playback.stopped': string; // response_id
  'transcript.user': string;
  'transcript.assistant': string;
  'function.called': { name: string; arguments: Record<string, any>; callId: string };
  'function.completed': { name: string; result: any; callId: string };
  'error': Error;
  'session.created': SessionInfo;
  'session.updated': SessionInfo;
}

export interface SessionInfo {
  id: string;
  model: string;
  voice: string;
  modalities: string[];
  instructions: string;
}

// ============================================================================
// OpenAI Realtime API Events (Server → Client)
// ============================================================================

export interface RealtimeServerEvent {
  type: string;
  event_id?: string;
}

export interface SessionCreatedEvent extends RealtimeServerEvent {
  type: 'session.created';
  session: {
    id: string;
    object: string;
    model: string;
    modalities: string[];
    instructions: string;
    voice: string;
    input_audio_format: string;
    output_audio_format: string;
    input_audio_transcription: any;
    turn_detection: any;
    tools: any[];
    tool_choice: string;
    temperature: number;
    max_response_output_tokens: string;
  };
}

export interface ResponseAudioTranscriptDeltaEvent extends RealtimeServerEvent {
  type: 'response.audio_transcript.delta';
  response_id: string;
  item_id: string;
  output_index: number;
  content_index: number;
  delta: string;
}

export interface ResponseAudioTranscriptDoneEvent extends RealtimeServerEvent {
  type: 'response.audio_transcript.done';
  response_id: string;
  item_id: string;
  output_index: number;
  content_index: number;
  transcript: string;
}

export interface InputAudioTranscriptionCompletedEvent extends RealtimeServerEvent {
  type: 'conversation.item.input_audio_transcription.completed';
  item_id: string;
  content_index: number;
  transcript: string;
}

export interface ResponseDoneEvent extends RealtimeServerEvent {
  type: 'response.done';
  response: {
    id: string;
    object: string;
    status: string;
    status_details: any;
    output: Array<{
      type: string;
      name?: string;
      call_id?: string;
      arguments?: string;
    }>;
  };
}

export interface ErrorEvent extends RealtimeServerEvent {
  type: 'error';
  error: {
    type: string;
    code: string;
    message: string;
    param: string | null;
  };
}

// ============================================================================
// OpenAI Realtime API Events (Client → Server)
// ============================================================================

export interface SessionUpdateClientEvent {
  type: 'session.update';
  session: {
    modalities?: string[];
    instructions?: string;
    voice?: string;
    input_audio_format?: string;
    output_audio_format?: string;
    input_audio_transcription?: {
      model: string;
    };
    turn_detection?: {
      type: string;
      threshold?: number;
      prefix_padding_ms?: number;
      silence_duration_ms?: number;
      eagerness?: string;
    } | null;
    tools?: Array<{
      type: string;
      name: string;
      description: string;
      parameters: any;
    }>;
    tool_choice?: string;
    temperature?: number;
  };
}

export interface ConversationItemCreateEvent {
  type: 'conversation.item.create';
  item: {
    type: 'message' | 'function_call_output';
    role?: 'user' | 'assistant';
    content?: Array<{
      type: 'input_text' | 'text';
      text: string;
    }>;
    call_id?: string;
    output?: string;
  };
}

export interface ResponseCreateEvent {
  type: 'response.create';
  response?: {
    modalities?: string[];
    instructions?: string;
  };
}

// ============================================================================
// Dual Agent Session
// ============================================================================

export interface DualAgentConfig {
  /** Session configuration shared by both agents */
  sessionConfig?: SessionConfig;
}

export interface DualAgentEventMap {
  /** Connection status changed */
  'connection.changed': ConnectionStatus;
  /** A message was completed (user or assistant) */
  'message.completed': Message;
  /** User speech transcript */
  'transcript.user': string;
  /** Assistant speech transcript (streaming) */
  'transcript.assistant': string;
  /** AI started speaking */
  'speech.started': void;
  /** AI finished speaking */
  'speech.completed': void;
  /** AI speech was interrupted by user */
  'speech.interrupted': void;
  /** Roles were swapped between the two agents */
  'roles.swapped': RoleSwapInfo;
  /** An error occurred */
  'error': Error;
}

export interface RoleSwapInfo {
  /** Current round number (starts at 1) */
  round: number;
  /** Which session is now listening ('A' or 'B') */
  listener: 'A' | 'B';
  /** Which session is now speaking ('A' or 'B') */
  speaker: 'A' | 'B';
}