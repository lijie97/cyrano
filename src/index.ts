/**
 * Cyrano - A lightweight voice agent framework for browser-based realtime AI conversations
 * 
 * @example
 * ```typescript
 * import { RealtimeAgent, RealtimeSession } from 'cyrano';
 * 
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
 * await session.connect({ apiKey: "<your-api-key>" });
 * ```
 * 
 * @packageDocumentation
 */

// Core classes
export { RealtimeAgent } from './RealtimeAgent';
export { RealtimeSession } from './RealtimeSession';
export { DualAgentSession } from './DualAgentSession';
export type { SessionFactory } from './DualAgentSession';

// Types
export type {
  // Agent config
  RealtimeAgentConfig,
  Voice,
  
  // Session config
  SessionConnectOptions,
  SessionConfig,
  Modality,
  TurnDetection,
  
  // Tools
  FunctionTool,
  FunctionParameters,
  ParameterDefinition,
  FunctionHandler,
  
  // Events
  ConnectionStatus,
  Message,
  SessionEventMap,
  SessionInfo,
  IRealtimeSession,
  
  // Dual Agent
  DualAgentConfig,
  DualAgentEventMap,
  RoleSwapInfo,
  
  // Server events (advanced usage)
  RealtimeServerEvent,
  SessionCreatedEvent,
  ResponseAudioTranscriptDeltaEvent,
  ResponseAudioTranscriptDoneEvent,
  InputAudioTranscriptionCompletedEvent,
  ResponseDoneEvent,
  ErrorEvent,
  
  // Client events (advanced usage)
  SessionUpdateClientEvent,
  ConversationItemCreateEvent,
  ResponseCreateEvent,
} from './types';
