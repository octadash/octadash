import { z } from 'zod'
import type { McpTool } from './mcp'

/**
 * The public REST API: every MCP tool is also `POST /api/v1/<tool>` with its
 * arguments as a JSON body, and the read-only ones `GET /api/v1/<tool>` with
 * them in the query. Same names, same arguments, same answers, same token
 * scopes: one list of tools, two ways in.
 */

/** Query values as arguments: `days=7` is a number, `products=["a","b"]` a list, anything else text. */
export function queryArguments(params: URLSearchParams): Record<string, unknown> {
  const args: Record<string, unknown> = {}
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key).map(parseValue)
    args[key] = values.length === 1 ? values[0] : values
  }
  return args
}

function parseValue(raw: string): unknown {
  const text = raw.trim()
  // Only values that look like JSON: a slug such as "123abc" stays text.
  if (/^(-?\d+(\.\d+)?|true|false|null|\[.*\]|\{.*\})$/s.test(text)) {
    try {
      return JSON.parse(text)
    } catch {
      return raw
    }
  }
  return raw
}

/** Read-only tools answer GET too; tools that change or delete need POST. */
export const readsOnly = (tool: Pick<McpTool<unknown>, 'writes' | 'deletes'>) =>
  !tool.writes && !tool.deletes

/** OpenAPI 3.1 for the tools given: what `GET /api/v1` serves. */
export function openApiFor<Ctx>(
  tools: McpTool<Ctx>[],
  info: { version: string; serverUrl: string },
) {
  const paths: Record<string, unknown> = {}
  const responses = {
    '200': { description: 'What the tool answered, as JSON.' },
    '400': { description: 'Invalid arguments: `details` says which.' },
    '401': { description: 'No token, or a token that no longer works.' },
    '403': { description: "The token's permissions do not include this tool." },
    '422': { description: 'The tool refused: `error` says why.' },
  }
  for (const tool of tools) {
    const schema = z.toJSONSchema(tool.input, { io: 'input', target: 'openapi-3.0' }) as {
      properties?: Record<string, { description?: string }>
      required?: string[]
    }
    const operation = {
      operationId: tool.name,
      summary: tool.title,
      description: tool.description,
      tags: [tool.deletes ? 'delete' : tool.writes ? 'write' : 'read'],
      responses,
    }
    const path: Record<string, unknown> = {
      post: {
        ...operation,
        requestBody: {
          required: false,
          content: { 'application/json': { schema } },
        },
      },
    }
    if (readsOnly(tool)) {
      path.get = {
        ...operation,
        operationId: `${tool.name}_get`,
        parameters: Object.entries(schema.properties ?? {}).map(([name, property]) => ({
          name,
          in: 'query',
          required: schema.required?.includes(name) ?? false,
          description: property.description,
          schema: property,
        })),
      }
    }
    paths[`/api/v1/${tool.name}`] = path
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Octadash API',
      version: info.version,
      description:
        'Every tool of the MCP server, over plain HTTP. Send a token made in Settings > AI apps (Manual token) as Authorization: Bearer oct_.... Raw data comes from /api/v1/export/{kind}.',
    },
    servers: [{ url: info.serverUrl }],
    security: [{ token: [] }],
    components: {
      securitySchemes: { token: { type: 'http', scheme: 'bearer', bearerFormat: 'oct_' } },
    },
    paths,
  }
}
