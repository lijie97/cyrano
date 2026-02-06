# Cyrano Basic Example

This example demonstrates Cyrano's multi-connection architecture for uninterruptible voice conversations.

## Features Demonstrated

- **Multi-Connection Architecture**: Two parallel WebRTC connections
- **Automatic Role Swapping**: Connections alternate between listening and speaking
- **Uninterruptible Speech**: AI speech is not affected by background noise
- **Manual Interrupt**: User can intentionally interrupt via button
- **Real-time Status**: Visual display of connection roles
- **Audio Visualization**: Waveform display for active audio

## How It Works

```
Round 1: Connection A listens → Connection B speaks
Round 2: Connection B listens → Connection A speaks
Round 3: Connection A listens → Connection B speaks
...
```

The speaking connection has VAD (Voice Activity Detection) disabled, so it cannot be interrupted by noise. Only manual interruption is possible.

## Running the Example

1. Build the library:
   ```bash
   npm install
   npm run build
   ```

2. Start the example server:
   ```bash
   npm run example
   ```

3. Open http://localhost:3000 in your browser

4. Enter your OpenAI API key and click **Connect**

## UI Elements

- **Connection Status**: Shows which connection (A/B) is currently listening or speaking
- **Round Indicator**: Displays the current conversation round
- **Speaking Indicator**: Shows when AI is actively speaking
- **Interrupt Button**: Manually interrupt the AI mid-speech
- **Waveform**: Visualizes audio input/output

## Notes

- This example uses the API key directly in the browser (for demo purposes only)
- For production, use a token endpoint to generate ephemeral tokens
- The multi-connection architecture uses two API connections
