/** One tool of an Octadash install, over its REST API (POST /api/v1/<tool>). */
export interface Api {
  call<T>(tool: string, args: Record<string, unknown>): Promise<T>
}

export function apiFor(
  url: string | undefined,
  token: string | undefined,
  fetcher: typeof fetch = fetch,
): Api {
  if (!url) {
    throw new Error(
      'Set OCTADASH_URL to the address of your Octadash panel, such as https://octadash.example.com.',
    )
  }
  if (!token) {
    throw new Error(
      'Set OCTADASH_TOKEN to a token made in Octadash settings > AI apps > Manual token (advanced).',
    )
  }
  const base = url.replace(/\/+$/, '').replace(/\/api\/v1$/, '')
  return {
    async call<T>(tool: string, args: Record<string, unknown>): Promise<T> {
      let response: Response
      try {
        response = await fetcher(`${base}/api/v1/${tool}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(args),
        })
      } catch (err) {
        throw new Error(`Could not reach ${base}: ${(err as Error).message}`)
      }
      const text = await response.text()
      let body: unknown = null
      try {
        body = text ? JSON.parse(text) : null
      } catch {
        // Not JSON: an older install, a proxy page. Said below.
      }
      if (!response.ok) {
        const error =
          body && typeof body === 'object' && 'error' in body
            ? String(body.error)
            : text.slice(0, 200)
        if (response.status === 404 && /Unknown tool/.test(error)) {
          throw new Error(
            `This Octadash does not have ${tool} yet: update it to a version with configuration as code.`,
          )
        }
        throw new Error(`${response.status} from ${base}: ${error}`)
      }
      if (body === null && text)
        throw new Error(`${base} did not answer with JSON. Is it an Octadash panel?`)
      return body as T
    },
  }
}
