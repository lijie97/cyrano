# Basic Example

A simple HTML page demonstrating the Cyrano voice agent framework.

## Running the Example

### Option 1: Using npm script (Recommended)

```bash
# From the cyrano root directory
npm install
npm run build
npm run example
```

Then open http://localhost:3000

### Option 2: Using any dev server

```bash
# Install vite globally
npm install -g vite

# Run from cyrano root
vite

# Or from examples/basic directory
cd examples/basic
vite
```

## Usage

1. Enter your OpenAI API key in the password field
2. (Optional) Modify the agent instructions
3. Click "Connect"
4. Start speaking or type messages

## Features Demonstrated

- Voice input/output with WebRTC
- Audio waveform visualization
- Message history display
- Microphone control
- Function calling (see `get_current_time` example)
