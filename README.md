# OmniRoute Chat

A simple Gen AI chat assistant. Every LLM request goes through your
[OmniRoute](https://github.com/diegosouzapw/OmniRoute) gateway, so you can switch providers,
use combos and fallbacks, and track usage in OmniRoute without touching this app.

## Features
- ChatGPT-style web chat with streaming replies and a Stop button
- Model picker filled from OmniRoute's `/v1/models` (or type any model id, e.g. `auto`)
- Editable system prompt and temperature
- Conversations saved in your browser (localStorage)
- The OmniRoute API key stays on the server; the browser never sees it
- No dependencies: just Node.js 18+

## Run it
1. Start OmniRoute (for example `npx omniroute`, or Docker) and connect at least one provider in its dashboard.
   Create an API key on its **Endpoints** page.
2. In this folder:
   ```bash
   cp .env.example .env     # then edit .env with your OmniRoute URL and key
   npm start
   ```
3. Open http://localhost:3000

## How it works
```
Browser (public/)  ->  server.js  ->  OmniRoute  /v1/chat/completions  ->  any provider
                      /api/chat       (stream: true, Bearer key)
                      /api/models     /v1/models
```
`server.js` adds the system prompt, forwards the conversation to OmniRoute with `stream: true`,
and relays the tokens back to the browser as Server-Sent Events.

## Testing without OmniRoute
`node test/mock-omniroute.js` starts a fake OpenAI-compatible gateway on port 20128 that echoes
your message, so you can try the UI before OmniRoute is set up.
