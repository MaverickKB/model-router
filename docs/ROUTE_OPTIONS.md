# Route options

## Reasoning defaults

Set a chat route’s `defaults` to `{"reasoning_effort": "none"}` to request reasoning off when the caller omits the setting. Explicit caller choices take precedence. The router skips this default on engines that list `reasoning_effort` under `unsupported_parameters`. For a model-specific policy, use a dedicated route with a matching model selector. Without a default, the engine determines its own behavior.

## Optional paid speech

The WebSocket endpoint `/v1/audio/speech` delivers caller-supplied words through the xAI TTS adapter. It requires a dedicated cloud route, an explicit agent grant and a protected static provider credential. Catalog discovery alone grants no access.

The router reads two environment variables at startup. Set them to the route and voice aliases your clients use.

| Variable | Default | Where the alias must match |
| --- | --- | --- |
| `MODEL_ROUTER_SPEECH_ROUTE` | `tts` | Dedicated route name, agent route grant and WebSocket `model` |
| `MODEL_ROUTER_SPEECH_VOICE` | `narrator` | Engine voice mapping key and WebSocket `voice` |

1. Configure a cloud engine with protocol `xai_tts`, base URL `https://api.x.ai/v1`, service `xai-tts` and a static credential in the router’s secret store. Set its `value_mappings` to `{"voice": {"narrator": "rex"}}` for the default alias. The adapter permits only the Rex provider voice.
2. Enable the dedicated route, require a caller key and select the cloud engine and service explicitly. Keep local chat routes separate.
3. Issue a key to an enabled agent with `allow_cloud` and explicit grants for the route, engine ID and `xai-tts` model. Use a Bearer authorization header over a protected connection.
4. With the default aliases the complete path is `/v1/audio/speech?model=tts&voice=narrator&language=en&codec=pcm&sample_rate=24000`. Each connection accepts one delivery. Send literal words in `text.delta` messages followed by `text.done`. Decode each `audio.delta` payload from base64 to mono 24 kHz signed 16-bit little-endian PCM. An `audio.done` message confirms transport completion.

Run `python -m pytest tests/test_speech*.py` to exercise authorization and audio delivery with a simulated provider.
