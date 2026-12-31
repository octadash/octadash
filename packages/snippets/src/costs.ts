/**
 * Usage cost from the app: a `$cost` event for each use the app paid a
 * provider for (a map load, a phone minute, a search request), with the
 * customer it was for. Costs counts it and puts it next to that customer's
 * revenue.
 */

export const COST_TABS = ['node', 'python', 'dotnet', 'posthog', 'http'] as const
export type CostTab = (typeof COST_TABS)[number]

export interface CostSnippetOptions {
  ingestUrl: string
  publicKey: string
}

export function costSnippet(tab: CostTab, o: CostSnippetOptions): string {
  const base = o.ingestUrl.replace(/\/+$/, '')
  const key = o.publicKey
  switch (tab) {
    case 'node':
      return `// npm install @octadash/node\nimport { Octadash } from '@octadash/node'\n\nconst octadash = new Octadash({ key: '${key}', host: '${base}' })\n\n// After each use the app pays for:\noctadash.cost({\n  provider: 'Google Maps',\n  item: 'Dynamic Maps',\n  quantity: 1,\n  unit: 'map load',\n  amount: 0.007, // or unitPrice, times quantity\n  currency: 'USD',\n  customer: account.gatewayCustomerId, // the Stripe, Asaas or AbacatePay customer id\n})`
    case 'python':
      return `import requests\n\nrequests.post(\n    "${base}/o/v1/events",\n    headers={"x-octadash-key": "${key}"},\n    json={"events": [{"event": "$cost", "properties": {\n        "$cost_provider": "Twilio",\n        "$cost_item": "Voice",\n        "$cost_quantity": 3.5,\n        "$cost_unit": "minute",\n        "$cost_unit_price": 0.014,\n        "$cost_currency": "USD",\n        "$customer": account.gateway_customer_id,\n    }}]},\n    timeout=5,\n)`
    case 'dotnet':
      return `using var http = new HttpClient();\nhttp.DefaultRequestHeaders.Add("x-octadash-key", "${key}");\nawait http.PostAsJsonAsync("${base}/o/v1/events", new {\n    events = new[] { new { @event = "$cost", properties = new Dictionary<string, object> {\n        ["$cost_provider"] = "Google Maps",\n        ["$cost_item"] = "Geocoding",\n        ["$cost_amount"] = 0.005m,\n        ["$cost_currency"] = "USD",\n        ["$customer"] = account.GatewayCustomerId,\n    } } }\n});`
    case 'posthog':
      return `// posthog-node, already pointed at Octadash\nposthog.capture({\n  distinctId: user.id,\n  event: '$cost',\n  properties: {\n    $cost_provider: 'Tavily',\n    $cost_item: 'search',\n    $cost_amount: 0.008,\n    $customer: account.gatewayCustomerId,\n  },\n})`
    case 'http':
      return `curl ${base}/o/v1/events \\\n  -H 'x-octadash-key: ${key}' \\\n  -H 'content-type: application/json' \\\n  -d '{"events":[{"event":"$cost","properties":{"$cost_provider":"Resend","$cost_item":"email","$cost_quantity":120,"$cost_unit_price":0.0009,"$cost_currency":"USD","$customer":"cus_123"}}]}'`
  }
}
