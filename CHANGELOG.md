# Changelog

## 0.2.0 (2026-12-20)

Drex as a Pi classifier: the extension also registers the provider `nace` with the classifier `drex-latest` (text and PNG or JPEG images), so a host that takes a classifier by provider and id can use `nace/drex-latest`. It reads `DREX_API_KEY` and `DREX_BASE_URL`, sends `X-Nace-Client: drex-pi/0.2.0`, and states Drex's image and request-size limits in `inputLimits`.

## 0.1.0 (2026-12-09)

First public release: the `drex_decide` tool, which sends a `state` and typed questions (`noul`, `choice`, `score`) to Drex and returns a probability for every option. Defaults to `https://console.nace.ai` and `drex-latest`. Validates input before sending, never throws, and retries 429, 5xx and network errors twice.
