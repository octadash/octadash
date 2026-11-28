/**
 * OpenRouter Broadcast, with no code in the app: OpenRouter sends a trace of
 * each request (model, tokens, what it billed) to an OpenTelemetry endpoint.
 * In OpenRouter › Observability, the "OpenTelemetry Collector" destination
 * takes the endpoint and the headers below; its API key filter keeps one
 * product's keys, so each product gets its own destination.
 */

export interface OpenRouterBroadcast {
  /** The destination's Endpoint field. */
  endpoint: string
  /** The destination's Headers field, a JSON object. */
  headers: string
}

export function openrouterBroadcast(o: {
  ingestUrl: string
  publicKey: string
}): OpenRouterBroadcast {
  return {
    endpoint: `${o.ingestUrl.replace(/\/+$/, '')}/otlp/v1/traces`,
    headers: JSON.stringify({ Authorization: `Bearer ${o.publicKey}` }),
  }
}
