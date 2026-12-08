import { createHash } from 'node:crypto'

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function textHash(value: string): string {
  return sha256(value.trim())
}

export function importKey(source: string, scope: string, sourceId: string): string {
  return sha256(`${source}:${scope}:${sourceId}`)
}

export function safeRunId(value: string): string {
  return value.replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'run'
}
