import type { ExistingMemory, ImportMemoryPayload, ImportResponse, SourceName } from '../types.js'
import { fetchJson } from '../core/retry.js'

export interface AudaxicClientOptions {
  apiKey: string
  baseUrl?: string
}

export class AudaxicClient {
  private readonly apiKey: string
  private readonly baseUrl: string

  constructor(options: AudaxicClientOptions) {
    this.apiKey = options.apiKey
    this.baseUrl = (options.baseUrl || process.env.AUDAXIC_BASE_URL || 'https://api.memory.audaxic.com').replace(/\/+$/, '')
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
    }
  }

  async listAllMemories(): Promise<ExistingMemory[]> {
    const out: ExistingMemory[] = []
    const limit = 100
    let offset = 0
    while (true) {
      const data = await fetchJson<{ memories?: Array<Record<string, unknown>> }>(
        `${this.baseUrl}/list?limit=${limit}&offset=${offset}`,
        { headers: this.headers() },
        { label: 'Audaxic /list' },
      )
      const rows = data.memories || []
      for (const row of rows) {
        const metadata = (row.metadata && typeof row.metadata === 'object') ? row.metadata as Record<string, unknown> : {}
        const importKey = typeof metadata.import_key === 'string' ? metadata.import_key : ''
        if (!importKey) continue
        out.push({
          id: String(row.id || ''),
          importKey,
          importHash: typeof metadata.import_hash === 'string' ? metadata.import_hash : null,
          text: String(row.memory || ''),
        })
      }
      if (rows.length < limit) break
      offset += limit
      if (offset > 1_000_000) throw new Error('Audaxic /list exceeded 1,000,000 memories')
    }
    return out
  }

  async importMemories(source: SourceName, batch: string, memories: ImportMemoryPayload[], dryRun = false): Promise<ImportResponse> {
    // A timeout or 5xx here is ambiguous: the server may have already written
    // and metered the batch. Retrying automatically could bill the same
    // memories twice. Fail the batch instead; a rerun pre-checks /list.
    return await fetchJson<ImportResponse>(
      `${this.baseUrl}/import`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          source,
          import_batch: batch,
          dry_run: dryRun,
          memories,
        }),
      },
      { label: 'Audaxic /import', attempts: 1 },
    )
  }

  async deleteMemory(id: string): Promise<void> {
    const response = await fetchJson<Record<string, unknown>>(
      `${this.baseUrl}/delete/${encodeURIComponent(id)}`,
      { method: 'DELETE', headers: this.headers() },
      { label: 'Audaxic /delete' },
    )
    if (response.success === false) throw new Error(`Could not delete ${id}`)
  }
}
