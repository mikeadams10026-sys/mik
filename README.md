# Complant AI

Complant AI is an anonymous AI chat assistant by Complant Technologies. It includes browser voice input, spoken answers, local chat history, and an OpenAI-compatible developer API.

## Required Render environment variable

Add one provider credential in Render > your service > Environment:

- `GROQ_API_KEY` — a Groq API key; or
- `OPENAI_API_KEY` — an OpenAI API key.

Do not put provider keys in the HTML or commit them to GitHub.

Optional settings:

- `AI_API_KEY` — provider key override
- `AI_BASE_URL` — OpenAI-compatible provider base URL
- `AI_MODEL` — model name accepted by your provider
- `API_KEY_SECRET` — long random secret used to sign Complant API keys. If omitted, the provider key is used for signing.

## Features

- Anonymous chat; no user login
- Microphone speech-to-text where supported by the browser
- Spoken assistant responses using browser speech synthesis
- Recent conversations stored locally in the visitor's browser
- Anonymous Complant API key creation
- OpenAI-compatible `POST /v1/chat/completions` endpoint

## API usage

Create a key in the API keys section of the app. It is shown only once. Anonymous keys expire after 365 days, have basic rate limits, and cannot be individually revoked. Do not expose a secret key in a public browser app.

Endpoint:

`POST /v1/chat/completions`

Use an Authorization header:

`Authorization: Bearer YOUR_COMPLANT_API_KEY`

Chat without a developer key uses `POST /api/chat`.

## Voice notes

Microphone input depends on browser speech-recognition support and microphone permission. Spoken replies use the browser's built-in speech synthesis. This is browser voice support, not a live two-way voice call.
