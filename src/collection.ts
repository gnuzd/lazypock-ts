import type { LazyPock } from './client'
import { ClientResponseError } from './errors'
import { field, type Filter, type FilterBuilder } from './filter'
import type {
  AuthModel,
  AuthRecord,
  Expansion,
  FileUrlOptions,
  FullListOptions,
  GetListOptions,
  ListResult,
  RealtimeEvent,
  RealtimeTopic,
  RecordModel,
  RecordQueryOptions,
  UnsubscribeFunc,
} from './types'

interface ServerList<T> {
  page: number
  perPage: number
  totalItems: number
  items: T[]
}

/**
 * Records, end-user auth, realtime and file URLs for one collection.
 *
 * `T` is the record shape (from the generated types), `Q` the columns `select`,
 * `sort` and `where` accept, `X` the relations `expand` can fill in.
 */
export class RecordCollection<
  T = RecordModel,
  Q extends string = keyof T & string,
  X extends Record<string, unknown> = Record<string, unknown>,
> {
  constructor(
    readonly client: LazyPock,
    readonly name: string,
    /** `fields` preset from {@link select}; merged into every read. */
    private preset?: string,
  ) {}

  /**
   * A derived service that asks for these columns only; the cached service is
   * untouched. The returned records are typed with just what was selected:
   * `client.collection('posts').select('id', 'title').getOne('x')` has no `views`.
   */
  select<K extends keyof T & string>(
    ...fields: K[]
  ): RecordCollection<Pick<T, K> & { id: string }, Q, X> {
    return new RecordCollection(this.client, this.name, fields.join(','))
  }

  /**
   * Read params: `filter` compiled, `sort`/`expand` arrays joined, `fields` preset
   * applied.
   */
  private readQuery(options: GetListOptions<Q, X>): Record<string, string | number | undefined> {
    const { filter, sort, fields, expand, ...rest } = options
    return {
      ...rest,
      sort: typeof sort === 'string' ? sort : sort?.join(','),
      expand: expand?.join(','),
      filter:
        typeof filter === 'function' ? String(filter(field as FilterBuilder<Q>)) : filter,
      fields: fields ?? this.preset,
    }
  }

  private get recordsUrl(): string {
    return `/api/collections/${encodeURIComponent(this.name)}/records`
  }

  private authUrl(action: string): string {
    return `/api/collections/${encodeURIComponent(this.name)}/${action}`
  }

  // ---- records -----------------------------------------------------------

  async getList(
    page = 1,
    perPage = 30,
    options: GetListOptions<Q, X> = {},
  ): Promise<ListResult<T & Expansion<X>>> {
    const data = await this.client.send<ServerList<T>>(this.recordsUrl, {
      query: { ...this.readQuery(options), page, perPage },
    })
    return {
      page: data.page,
      perPage: data.perPage,
      totalItems: data.totalItems,
      totalPages: data.perPage > 0 ? Math.ceil(data.totalItems / data.perPage) : 0,
      items: data.items as (T & Expansion<X>)[],
    }
  }

  /** Every record matching the options, paged 200 at a time. */
  async getFullList(options: FullListOptions<Q, X> = {}): Promise<(T & Expansion<X>)[]> {
    const { batch = 1000, ...query } = options
    const perPage = Math.min(Math.max(batch, 1), 200)
    const items: (T & Expansion<X>)[] = []
    for (let page = 1; ; page++) {
      const result = await this.getList(page, perPage, query)
      items.push(...result.items)
      if (result.items.length === 0 || page >= result.totalPages) return items
    }
  }

  /** The first record matching `filter` (a raw string or a {@link Filter}); throws 404 when none match. */
  async getFirstListItem(
    filter: string | Filter,
    options: GetListOptions<Q, X> = {},
  ): Promise<T & Expansion<X>> {
    const result = await this.getList(1, 1, { ...options, filter: String(filter) })
    const first = result.items[0]
    if (!first) throw new ClientResponseError(404, 'no record found')
    return first
  }

  async getOne(id: string, options: GetListOptions<Q, X> = {}): Promise<T & Expansion<X>> {
    return this.client.send<T & Expansion<X>>(`${this.recordsUrl}/${encodeURIComponent(id)}`, {
      query: this.readQuery(options),
    })
  }

  async create(data: Partial<T>): Promise<T> {
    return this.client.send<T>(this.recordsUrl, { method: 'POST', body: data })
  }

  async update(id: string, data: Partial<T>): Promise<T> {
    return this.client.send<T>(`${this.recordsUrl}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: data,
    })
  }

  async delete(id: string): Promise<boolean> {
    const data = await this.client.send<{ deleted?: boolean }>(
      `${this.recordsUrl}/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    )
    return data?.deleted ?? true
  }

  /** URL of a file held by `record`; `size` adds an image variant. */
  getFileUrl(record: { id: string }, filename: string, options: FileUrlOptions = {}): string {
    const field = findFileField(record as unknown as Record<string, unknown>, filename)
    if (!field) throw new Error(`${filename} is not a file of ${this.name}/${record.id}`)
    const segments = [this.name, record.id, field, filename]
    if (options.size) segments.push(options.size)
    return this.client.buildUrl(`/api/files/${segments.map(encodeURIComponent).join('/')}`)
  }

  // ---- end-user auth -----------------------------------------------------

  /** Sign in and save the session to the auth store. */
  async authWithPassword(identity: string, password: string): Promise<AuthModel> {
    const auth = await this.client.send<AuthModel>(this.authUrl('auth-with-password'), {
      method: 'POST',
      body: { identity, password },
      noRetry: true,
    })
    this.client.authStore.save(auth.token, auth.record, this.name)
    return auth
  }

  /** Trade the stored session for a fresh token. */
  authRefresh(): Promise<AuthModel> {
    return this.client.refreshAuth(this.name)
  }

  /** The current signed-in record, or null without a usable session. */
  async authSession(): Promise<AuthRecord | null> {
    if (!this.client.authStore.isValid) return null
    try {
      const data = await this.client.send<{ record: AuthRecord }>(this.authUrl('auth-session'), {
        noRetry: true,
      })
      this.client.authStore.save(this.client.authStore.token, data.record, this.name)
      return data.record
    } catch {
      return null
    }
  }

  /** Revoke the session server-side, then clear it locally. */
  async signOut(): Promise<void> {
    try {
      await this.client.send(this.authUrl('auth-sign-out'), { method: 'POST', noRetry: true })
    } catch {
      // already revoked or expired; clearing locally is still correct
    }
    this.client.authStore.clear()
  }

  /** Mail a confirmation token to the signed-in account. Needs a session. */
  async requestVerification(): Promise<void> {
    await this.client.send(this.authUrl('auth-request-verification'), {
      method: 'POST',
      noRetry: true,
    })
  }

  async confirmVerification(token: string): Promise<void> {
    await this.client.send(this.authUrl('auth-confirm-verification'), {
      method: 'POST',
      body: { token },
      noRetry: true,
    })
  }

  async requestPasswordReset(email: string): Promise<void> {
    await this.client.send(this.authUrl('auth-request-password-reset'), {
      method: 'POST',
      body: { email },
      noRetry: true,
    })
  }

  async confirmPasswordReset(
    token: string,
    password: string,
    passwordConfirm = password,
  ): Promise<void> {
    await this.client.send(this.authUrl('auth-confirm-password-reset'), {
      method: 'POST',
      body: { token, password, passwordConfirm },
      noRetry: true,
    })
  }

  // ---- realtime ----------------------------------------------------------

  /** `topic` is `*` or one of `create` / `update` / `delete`. */
  subscribe(topic: RealtimeTopic, callback: (event: RealtimeEvent<T>) => void): UnsubscribeFunc {
    return this.client.realtime.subscribe(
      this.name,
      topic,
      callback as unknown as (event: RealtimeEvent) => void,
    )
  }

  unsubscribe(topic?: RealtimeTopic): void {
    this.client.realtime.unsubscribe(this.name, topic)
  }
}

/** The field of `record` whose value is `filename`. */
function findFileField(record: Record<string, unknown>, filename: string): string | undefined {
  for (const [key, value] of Object.entries(record)) {
    if (value === filename) return key
    if (Array.isArray(value) && value.includes(filename)) return key
  }
  return undefined
}
