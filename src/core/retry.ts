export interface RetryOptions {
  attempts?: number
  baseDelayMs?: number
  timeoutMs?: number
  label?: string
}

export class HttpError extends Error {
  status: number
  body: string
  constructor(status: number, body: string, label: string) {
    super(`${label} failed with HTTP ${status}: ${body.slice(0, 500)}`)
    this.status = status
    this.body = body
  }
}

export async function fetchWithRetry(url: string, init: RequestInit = {}, options: RetryOptions = {}): Promise<Response> {
  const attempts = options.attempts ?? 6
  const baseDelay = options.baseDelayMs ?? 700
  const timeout = options.timeoutMs ?? 60_000
  const label = options.label ?? 'HTTP request'
  let lastError: unknown

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeout),
      })
      if (response.status === 429 || response.status >= 500) {
        const retryAfter = Number(response.headers.get('retry-after') || 0)
        const delay = retryAfter > 0 ? retryAfter * 1000 : baseDelay * 2 ** (attempt - 1)
        const body = await response.clone().text().catch(() => '')
        lastError = new HttpError(response.status, body, label)
        if (attempt < attempts) {
          await new Promise((resolve) => setTimeout(resolve, Math.min(delay, 30_000)))
          continue
        }
      }
      return response
    } catch (error) {
      lastError = error
      if (attempt < attempts) {
        const delay = baseDelay * 2 ** (attempt - 1)
        await new Promise((resolve) => setTimeout(resolve, Math.min(delay, 30_000)))
        continue
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`${label} failed`)
}

export async function fetchJson<T>(
  url: string,
  init: RequestInit = {},
  options: RetryOptions = {},
): Promise<T> {
  const response = await fetchWithRetry(url, init, options)
  const text = await response.text()
  if (!response.ok) throw new HttpError(response.status, text, options.label ?? 'HTTP request')
  if (!text) return {} as T
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(`${options.label ?? 'HTTP request'} returned non-JSON: ${text.slice(0, 300)}`)
  }
}
