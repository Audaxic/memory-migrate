export function normalizeText(value: unknown): string {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\u0000/g, '')
    .trim()
}

export function normalizeIso(value: unknown, fallback: string | null = null): string | null {
  if (value === null || value === undefined || value === '') return fallback
  const text = String(value).trim()
  const candidate = text.endsWith('Z') ? `${text.slice(0, -1)}+00:00` : text
  const date = new Date(candidate)
  if (Number.isNaN(date.getTime())) return fallback
  return date.toISOString()
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function asString(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  return text || null
}
