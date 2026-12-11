import type { AuthStore } from './stores'
import type {
  HeadersInitLike,
  RealtimeAction,
  RealtimeEvent,
  RealtimeMessage,
  RealtimeTopic,
  RecordModel,
  UnsubscribeFunc,
} from './types'

/** The bits of LazyPock the realtime service needs. */
export interface RealtimeClient {
  readonly authStore: AuthStore
  buildUrl(path: string, query?: Record<string, string | number | undefined>): string
  headers(extra?: HeadersInitLike): Headers
}

interface Subscription {
  collection: string
  topic: RealtimeTopic
  callback: (event: RealtimeEvent) => void
}

const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 30000

/**
 * One SSE connection shared by every collection subscription, re-established
 * whenever the set of subscribed collections changes or the connection drops.
 */
export class RealtimeService {
  private subs: Subscription[] = []
  private controller: AbortController | null = null
  private connectionId = ''
  private closed = true
  private retry = 0
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly client: RealtimeClient) {
    this.client.authStore.onChange(() => this.reconnect())
  }

  /** The current connection id; writes send it as `X-Connection-Id`. */
  get id(): string {
    return this.connectionId
  }

  subscribe<T extends RecordModel>(
    collection: string,
    topic: RealtimeTopic,
    callback: (event: RealtimeEvent<T>) => void,
  ): UnsubscribeFunc {
    const sub: Subscription = {
      collection,
      topic,
      callback: callback as unknown as (event: RealtimeEvent) => void,
    }
    this.subs.push(sub)
    this.reconnect()
    return () => this.unsubscribe(collection, topic)
  }

  unsubscribe(collection: string, topic?: RealtimeTopic): void {
    this.subs = this.subs.filter(
      (s) => s.collection !== collection || (topic !== undefined && s.topic !== topic),
    )
    if (this.subs.length === 0) this.close()
    else this.reconnect()
  }

  private close(): void {
    this.closed = true
    clearTimeout(this.timer)
    this.controller?.abort()
    this.controller = null
  }

  private reconnect(): void {
    if (this.subs.length === 0) return
    this.close()
    void this.connect()
  }

  private async connect(): Promise<void> {
    this.closed = false
    const collections = [...new Set(this.subs.map((s) => s.collection))].sort().join(',')
    this.connectionId = randomId()

    const controller = new AbortController()
    this.controller = controller
    const url = this.client.buildUrl('/api/realtime', {
      collection: collections,
      connectionId: this.connectionId,
    })

    try {
      const response = await fetch(url, {
        headers: this.client.headers({ Accept: 'text/event-stream' }),
        signal: controller.signal,
      })
      if (!response.ok || !response.body) {
        throw new Error(`realtime connection failed (${response.status})`)
      }
      this.retry = 0
      await readSSE(response.body, (event, data) => this.dispatch(event, data))
    } catch {
      // aborted or failed; fall through to reconnect
    }

    if (this.closed || this.controller !== controller) return
    this.scheduleReconnect()
  }

  private scheduleReconnect(): void {
    if (this.subs.length === 0) return
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** this.retry, RECONNECT_MAX_MS)
    this.retry++
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.connect(), delay)
  }

  private dispatch(action: string, data: string): void {
    let message: RealtimeMessage
    try {
      message = JSON.parse(data) as RealtimeMessage
    } catch {
      return
    }
    for (const sub of this.subs) {
      if (sub.collection !== message.collection) continue
      if (sub.topic !== '*' && sub.topic !== action) continue
      sub.callback({
        action: action as RealtimeAction,
        // deletes carry no record body, only the id
        record: (message.record ?? { id: message.id }) as RecordModel,
      })
    }
  }
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 12)
}

/** Consumes an SSE byte stream, calling `onEvent` per complete frame. */
export async function readSSE(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: string, data: string) => void,
): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    buffer = buffer.replace(/\r\n/g, '\n')
    let end: number
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const frame = parseFrame(buffer.slice(0, end))
      buffer = buffer.slice(end + 2)
      if (frame.data !== null) onEvent(frame.event, frame.data)
    }
  }
  reader.releaseLock()
}

/** Splits one `event:`/`data:` frame. Exported for tests. */
export function parseFrame(frame: string): { event: string; data: string | null } {
  let event = 'message'
  const data: string[] = []
  for (const line of frame.split('\n')) {
    if (line === '' || line.startsWith(':')) continue
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') event = value
    else if (field === 'data') data.push(value)
  }
  return { event, data: data.length > 0 ? data.join('\n') : null }
}
