import { RecordCollection } from './collection'
import { ClientResponseError } from './errors'
import { RealtimeService } from './realtime'
import { LocalAuthStore, type AuthStore } from './stores'
import type {
  AuthModel,
  CollectionSchema,
  ExpandFieldsOf,
  HeadersInitLike,
  KnownNames,
  QueryFieldsOf,
  RecordModel,
  RecordOf,
  UploadedFile,
  UploadInput,
  UploadOptions,
} from './types'

export interface SendOptions extends Omit<RequestInit, 'body'> {
  /** A plain object/array is JSON-encoded; anything else (FormData, Blob) is sent as-is. */
  body?: unknown
  /** Query parameters; `undefined` and `""` are dropped. */
  query?: Record<string, string | number | undefined>
  /**
   * Skip the automatic 401 refresh-and-replay. The auth endpoints set it (a
   * rejected credential must not rotate anything) and so may a caller that
   * handles 401 itself.
   */
  noRetry?: boolean
}

export interface ClientOptions {
  /** Where the session is kept. Defaults to `localStorage` (memory if absent). */
  authStore?: AuthStore
  /**
   * An API key from the Studio. It reads the schema and nothing else, so it is only
   * used by `schema()` — end-user records and auth always go through `authStore`.
   */
  apiKey?: string
  /** Runs before every request; mutate the url/options (e.g. add headers). */
  beforeSend?: (url: string, options: RequestInit) => void | Promise<void>
  /** Runs after every response, before the payload is returned. */
  afterSend?: (response: Response, data: unknown) => void | Promise<void>
}

/**
 * The Lazypock client. End-user surface only: records, end-user auth, realtime
 * and file URLs. There is no administration API here — `schema()` is the one read
 * an API key can make.
 */
export class LazyPock {
  readonly baseUrl: string
  readonly authStore: AuthStore
  readonly realtime: RealtimeService
  readonly apiKey?: string
  beforeSend?: ClientOptions['beforeSend']
  afterSend?: ClientOptions['afterSend']

  private collections = new Map<string, RecordCollection>()
  constructor(baseUrl = '/', options: ClientOptions | AuthStore = {}) {
    this.baseUrl = baseUrl
    const opts = isAuthStore(options) ? { authStore: options } : options
    this.authStore = opts.authStore ?? new LocalAuthStore()
    this.apiKey = opts.apiKey
    this.beforeSend = opts.beforeSend
    this.afterSend = opts.afterSend
    this.realtime = new RealtimeService(this)
  }

  /**
   * A cached service for one collection; safe to call on every render.
   *
   * With generated types the name is checked against the real collections and the
   * records are typed:
   *
   *   client.collection('posts').select('id', 'title').getList(1, 30)
   *
   * Without them (no codegen yet) any name compiles and records are `RecordModel`.
   */
  collection<K extends KnownNames>(
    name: K,
  ): RecordCollection<RecordOf<K>, QueryFieldsOf<K>, ExpandFieldsOf<K>> {
    let service = this.collections.get(name)
    if (!service) {
      service = new RecordCollection(this, name)
      this.collections.set(name, service)
    }
    return service as unknown as RecordCollection<
      RecordOf<K>,
      QueryFieldsOf<K>,
      ExpandFieldsOf<K>
    >
  }

  /**
   * Upload a file. Without a target it lands in the media library, and its `name`
   * is what a record's file field holds: upload first, then create or update the
   * record with that name — the write attaches the file. With `collection`,
   * `record` and `field` together it belongs to an existing record's field at once.
   *
   * A `Blob` should carry a name (`new File([bytes], 'cats.png')`); React Native's
   * `{ uri, name, type }` FormData value works as well.
   */
  async upload(file: UploadInput, options: UploadOptions = {}): Promise<UploadedFile> {
    const form = new FormData()
    if (isUriFile(file)) {
      form.append('file', file as unknown as Blob)
    } else {
      form.append('file', file, (file as File).name || 'upload')
    }
    // Sent only when given; the server wants all three or none.
    if (options.collection) form.append('collection', options.collection)
    if (options.record) form.append('record', options.record)
    if (options.field) form.append('field', options.field)
    return this.send<UploadedFile>('/api/files', { method: 'POST', body: form })
  }

  /**
   * The collection schema. Needs `apiKey`: the session token is not a device token,
   * so the server rejects it here (`SchemaReader`), while an API key reads the schema
   * and nothing else.
   */
  async schema(): Promise<CollectionSchema[]> {
    if (!this.apiKey) throw new Error('LazyPock: schema() needs an apiKey')
    return this.send<CollectionSchema[]>('/api/collections', {
      // A session is never sent here, so a 401 must not trigger a refresh.
      noRetry: true,
      headers: { Authorization: `Bearer ${this.apiKey}` },
    })
  }

  /** Joins `path` onto the base URL and appends the query string. */
  buildUrl(path: string, query?: Record<string, string | number | undefined>): string {
    const base = this.baseUrl.replace(/\/+$/, '')
    const url = base + (path.startsWith('/') ? path : `/${path}`)
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== '') params.set(key, String(value))
    }
    const qs = params.toString()
    return qs ? `${url}?${qs}` : url
  }

  /** Request headers with the bearer token added, unless the caller set its own. */
  headers(extra?: HeadersInitLike): Headers {
    const headers = new Headers(extra)
    if (this.authStore.token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${this.authStore.token}`)
    }
    return headers
  }

  /** The one request path; every service method goes through here. */
  async send<T = unknown>(path: string, options: SendOptions = {}): Promise<T> {
    try {
      return await this.request<T>(path, options)
    } catch (error) {
      if (!this.canRefresh(error, options)) throw error
      try {
        await this.refreshAuth()
      } catch {
        // the session is gone (the store is cleared) — the original error says why
        throw error
      }
      return await this.request<T>(path, { ...options, noRetry: true })
    }
  }

  /**
   * Trade the stored session for a fresh token and save it: `auth-refresh`
   * revokes the presented token, so a stolen copy is worth one request.
   * `collection` defaults to the one the session was created for.
   *
   * Throws when there is nothing to refresh, and clears the store when the
   * server rejects the session.
   */
  async refreshAuth(collection = this.authStore.collection): Promise<AuthModel> {
    const stale = this.authStore.token
    if (!stale || !collection) {
      throw new ClientResponseError(401, 'there is no session to refresh')
    }
    try {
      const auth = await this.request<AuthModel>(
        `/api/collections/${encodeURIComponent(collection)}/auth-refresh`,
        { method: 'POST', noRetry: true },
      )
      // Another client sharing this store may have rotated first; keep its token.
      if (this.authStore.token === stale) this.authStore.save(auth.token, auth.record, collection)
      return auth
    } catch (error) {
      // Only a rejection of the token we actually presented ends the session;
      // otherwise we would sign out a session another instance just refreshed.
      if (isStatus(error, 401) && this.authStore.token === stale) this.authStore.clear()
      throw error
    }
  }

  /** Whether a failure is worth refreshing the session for and replaying. */
  private canRefresh(error: unknown, options: SendOptions): boolean {
    return (
      !options.noRetry &&
      isStatus(error, 401) &&
      this.authStore.isValid &&
      this.authStore.collection !== ''
    )
  }

  private async request<T>(path: string, options: SendOptions): Promise<T> {
    const { query, body: given, noRetry: _, ...init } = options
    const url = this.buildUrl(path, query)
    const headers = this.headers(init.headers as HeadersInitLike | undefined)

    let body = given
    if (isPlainData(body)) {
      headers.set('Content-Type', 'application/json')
      body = JSON.stringify(body)
    }
    // Writes advertise this SSE connection so the writer's own stream skips them.
    if (this.realtime.id) headers.set('X-Connection-Id', this.realtime.id)

    const config: RequestInit = { ...init, headers, body: body as RequestInit['body'] }
    await this.beforeSend?.(url, config)

    const response = await fetch(url, config)
    const json = await readJson(response)
    const payload = unwrap(json)
    await this.afterSend?.(response, payload)

    if (!response.ok) {
      throw new ClientResponseError(response.status, errorMessage(json, response), payload)
    }
    return payload as T
  }
}

function isAuthStore(value: unknown): value is AuthStore {
  return typeof (value as AuthStore | null)?.save === 'function'
}

function isStatus(error: unknown, status: number): boolean {
  return error instanceof ClientResponseError && error.status === status
}

/** React Native's FormData file value, which is not a `Blob`. */
function isUriFile(value: UploadInput): value is { uri: string; name?: string; type?: string } {
  return typeof (value as { uri?: unknown }).uri === 'string'
}

/** A JSON-serialisable body (plain object or array), as opposed to FormData, Blob, … */
function isPlainData(body: unknown): body is Record<string, unknown> | unknown[] {
  if (body === null || typeof body !== 'object') return false
  if (Array.isArray(body)) return true
  const proto = Object.getPrototypeOf(body)
  return proto === Object.prototype || proto === null
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** Every response is `{code, message, data}`; the caller wants `data`. */
function unwrap(json: unknown): unknown {
  if (
    json !== null &&
    typeof json === 'object' &&
    typeof (json as { code?: unknown }).code === 'number' &&
    typeof (json as { message?: unknown }).message === 'string' &&
    'data' in json
  ) {
    return (json as { data: unknown }).data
  }
  return json
}

function errorMessage(json: unknown, response: Response): string {
  const message = (json as { message?: unknown } | null)?.message
  if (typeof message === 'string' && message) return message
  return response.statusText || `request failed (${response.status})`
}
