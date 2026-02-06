# Cyrano

> *"One speaks, another listens — like the moonlit proxy, I carry the voice of two souls as one."*

A high-performance voice agent framework that achieves **uninterruptible AI speech** through multi-connection architecture. Built for OpenAI's Realtime API.

<p align="center">
  <img src="https://img.shields.io/npm/v/cyrano?style=flat-square" alt="npm version" />
  <img src="https://img.shields.io/npm/l/cyrano?style=flat-square" alt="license" />
  <img src="https://img.shields.io/badge/TypeScript-Ready-blue?style=flat-square" alt="TypeScript" />
</p>

## The Problem

Traditional voice agents have a critical flaw: **AI speech gets interrupted by any sound**.

- Background noise triggers VAD (Voice Activity Detection)
- User's "uh-huh" or "okay" cuts off the AI mid-sentence
- Coughing, typing, or ambient sounds cause interruptions
- The conversation feels unnatural and frustrating

## The Solution: Multi-Connection Architecture

Cyrano establishes **two parallel connections** to OpenAI's Realtime API, with roles that swap after each turn:

```
┌─────────────────────────────────────────────────────────────┐
│                         Round 1                             │
│  ┌─────────────────┐              ┌─────────────────┐      │
│  │  Connection A   │              │  Connection B   │      │
│  │   🎤 LISTENING  │  ──sync──►   │   🔊 SPEAKING   │      │
│  │   VAD: ON       │              │   VAD: OFF      │      │
│  └─────────────────┘              └─────────────────┘      │
└─────────────────────────────────────────────────────────────┘
                              ↓ Roles swap after response
┌─────────────────────────────────────────────────────────────┐
│                         Round 2                             │
│  ┌─────────────────┐              ┌─────────────────┐      │
│  │  Connection A   │              │  Connection B   │      │
│  │   🔊 SPEAKING   │  ◄──sync──   │   🎤 LISTENING  │      │
│  │   VAD: OFF      │              │   VAD: ON       │      │
│  └─────────────────┘              └─────────────────┘      │
└─────────────────────────────────────────────────────────────┘
```

**How it works:**
1. One connection **listens** to user input (microphone ON, VAD enabled)
2. The other connection **speaks** the response (microphone OFF, VAD disabled)
3. The speaking connection **cannot be interrupted by noise**
4. After each response, **roles swap** automatically
5. Conversation history is **synchronized** between both connections

## Features

- 🔇 **Uninterruptible Speech**: AI completes its thoughts without noise interruptions
- 🔄 **Automatic Role Swapping**: Seamless alternation between connections
- ✋ **Manual Interrupt**: Users can still interrupt intentionally via button
- 🔧 **Tool Support**: Define custom functions that the AI can call
- 📡 **Real-time**: Stream audio and text with WebRTC
- 📦 **Lightweight**: Minimal dependencies, small bundle size
- 🔒 **Type-safe**: Full TypeScript support

## Installation

```bash
npm install cyrano
```

## Quick Start

```typescript
import { RealtimeAgent, DualAgentSession } from 'cyrano';

// Create an agent with instructions
const agent = new RealtimeAgent({
  name: "Assistant",
  instructions: "You are a helpful assistant.",
  voice: "alloy",
});

// Create a session (establishes two connections internally)
const session = new DualAgentSession(agent);

// Listen for events
session.on('message.completed', (message) => {
  console.log(`${message.type}: ${message.content}`);
});

session.on('roles.swapped', ({ round, listener, speaker }) => {
  console.log(`Round ${round}: Connection ${listener} listening, ${speaker} speaking`);
});

// Connect
await session.connect({
  apiKey: "<your-openai-api-key>",
});

// Manually interrupt if needed
document.getElementById('interruptBtn').onclick = () => {
  session.interrupt();
};
```

## API Reference

### RealtimeAgent

The `RealtimeAgent` class represents an AI agent configuration.

```typescript
const agent = new RealtimeAgent({
  name: "Assistant",           // Agent name
  instructions: "...",         // System prompt
  voice: "alloy",              // Voice: alloy, echo, fable, onyx, nova, shimmer
  model: "gpt-realtime",  // Model to use
  temperature: 0.8,            // Response temperature
});
```

#### Adding Tools

```typescript
agent.addTool({
  name: "get_weather",
  description: "Get current weather for a location",
  parameters: {
    location: { 
      type: "string", 
      description: "City name" 
    }
  },
  handler: async (location) => {
    // Fetch weather data...
    return { temperature: 72, condition: "sunny" };
  }
});
```

### DualAgentSession

The core class that manages two WebRTC connections with automatic role swapping.

```typescript
const session = new DualAgentSession(agent, {
  sessionConfig: {
    modalities: ['text', 'audio'],
    turnDetection: {
      type: 'server_vad',
      threshold: 0.5,
    },
  },
});
```

#### Connection

```typescript
await session.connect({
  // Option 1: Direct API key (for demos/prototypes)
  apiKey: "sk-...",
  
  // Option 2: Token endpoint (recommended for production)
  tokenEndpoint: "/api/realtime/token",
  tokenHeaders: { Authorization: "Bearer ..." },
});

// Disconnect both sessions
session.disconnect();
```

#### Interaction

```typescript
// Send a text message
session.sendMessage("Hello, how are you?");

// Manually interrupt the speaking connection
await session.interrupt();
```

#### Event Handling

```typescript
// Connection status
session.on('connection.changed', (status) => {
  // 'disconnected' | 'connecting' | 'connected'
});

// Role swapping
session.on('roles.swapped', ({ round, listener, speaker }) => {
  // round: number, listener: 'A' | 'B', speaker: 'A' | 'B'
});

// Speech events
session.on('speech.started', () => {
  // AI started speaking
});

session.on('speech.completed', () => {
  // AI finished speaking
});

session.on('speech.interrupted', () => {
  // User manually interrupted
});

// Message events
session.on('message.completed', (message) => {
  // { id, type: 'user' | 'assistant', content, timestamp }
});

// Transcripts
session.on('transcript.user', (text) => {
  // User speech transcription
});

session.on('transcript.assistant', (text) => {
  // Assistant speech transcription
});

// Errors
session.on('error', (error) => {
  console.error(error);
});
```

#### State

```typescript
// Check connection status
session.isConnected  // boolean
session.status       // 'disconnected' | 'connecting' | 'connected'

// Check if AI is currently speaking
session.isSpeaking   // boolean

// Current round number
session.round        // number

// Access individual sessions
session.listener     // RealtimeSession (currently listening)
session.speaker      // RealtimeSession (currently speaking)
```

### RealtimeSession (Low-level)

For advanced use cases, you can use `RealtimeSession` directly for single-connection mode:

```typescript
import { RealtimeAgent, RealtimeSession } from 'cyrano';

const agent = new RealtimeAgent({ ... });
const session = new RealtimeSession(agent);

await session.connect({ apiKey: "..." });
```

## Production Considerations

### Token Endpoint

For production use, don't expose your API key in the browser. Create a server endpoint:

```typescript
// Server-side (Node.js example)
app.get('/api/realtime/token', async (req, res) => {
  const response = await fetch('https://api.openai.com/v1/realtime/sessions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'gpt-realtime',
      voice: 'alloy',
    }),
  });
  
  const data = await response.json();
  res.json({ token: data.client_secret.value });
});

// Client-side
await session.connect({
  tokenEndpoint: '/api/realtime/token',
});
```

### Cost Consideration

The multi-connection architecture uses **two API connections**. This doubles the connection cost but provides significantly better user experience for production voice applications.

## Examples

See the `examples/` directory:

- **basic/**: Full demo with connection status visualization

### Running Examples

```bash
# Install dependencies
npm install

# Build the library
npm run build

# Run the example server
npm run example
```

Then open http://localhost:3000 in your browser.

## Development

```bash
# Install dependencies
npm install

# Build
npm run build

# Watch mode
npm run dev

# Type check
npm run typecheck
```

## Why "Cyrano"?

Named after Cyrano de Bergerac, the legendary poet who spoke for another. In Cyrano's architecture, one connection speaks while the other listens — each taking turns to deliver eloquent, uninterrupted conversation.

## License

MIT
