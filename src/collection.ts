import type { LazyPock } from './client'
import { ClientResponseError } from './errors'
import { field, type Filter, type FilterBuilder } from './filter'
import type {
  AuthModel,
  AuthRecord,
  AuthResult,
  Expansion,
  FileUrlOptions,
  FullListOptions,
  GetListOptions,
  ListResult,
  MfaEnrollment,
  RealtimeEvent,
  RealtimeTopic,
  RecordModel,
  RecordQueryOptions,
  UnsubscribeFunc,
} from './types'
import { isMfaChallenge } from './types'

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

  /**
   * Saves a completed sign-in. A challenge is left untouched: the caller has to
   * call {@link authWithMfa} and that call saves the session.
   */
  private signIn(result: AuthResult): AuthResult {
    if (!isMfaChallenge(result)) {
      this.client.authStore.save(result.token, result.record, this.name)
    }
    return result
  }

  /**
   * Sign in and save the session. An account with a confirmed second factor gets
   * `{ mfaToken, mfaRequired }` back instead; spend it with {@link authWithMfa}.
   */
  async authWithPassword(identity: string, password: string): Promise<AuthResult> {
    return this.signIn(
      await this.client.send<AuthResult>(this.authUrl('auth-with-password'), {
        method: 'POST',
        body: { identity, password },
        noRetry: true,
      }),
    )
  }

  /** Mail a sign-in code to `email`. Answers whether or not the address exists. */
  async requestOtp(email: string): Promise<void> {
    await this.client.send(this.authUrl('auth-request-otp'), {
      method: 'POST',
      body: { email },
      noRetry: true,
    })
  }

  /**
   * Spend a mailed sign-in code and save the session. `email` is optional; sending it
   * clears that address's failed-attempt counter.
   */
  async authWithOtp(code: string, email?: string): Promise<AuthResult> {
    return this.signIn(
      await this.client.send<AuthResult>(this.authUrl('auth-with-otp'), {
        method: 'POST',
        body: { code, email },
        noRetry: true,
      }),
    )
  }

  /** Spend the second factor's token and code (a TOTP or a recovery code). */
  async authWithMfa(mfaToken: string, code: string): Promise<AuthModel> {
    const auth = await this.client.send<AuthModel>(this.authUrl('auth-with-mfa'), {
      method: 'POST',
      body: { mfaToken, code },
      noRetry: true,
    })
    this.client.authStore.save(auth.token, auth.record, this.name)
    return auth
  }

  /**
   * Start a second-factor enrolment: a fresh secret and the `otpauth://` URI a QR
   * code holds. Repeatable until confirmed. Needs a session.
   */
  async mfaEnroll(): Promise<MfaEnrollment> {
    return this.client.send<MfaEnrollment>(this.authUrl('auth-mfa-enroll'), {
      method: 'POST',
      noRetry: true,
    })
  }

  /** Confirm the authenticator app with a code; returns the one-time recovery codes. */
  async mfaConfirm(code: string): Promise<string[]> {
    const data = await this.client.send<{ recoveryCodes: string[] }>(
      this.authUrl('auth-mfa-confirm'),
      { method: 'POST', body: { code }, noRetry: true },
    )
    return data.recoveryCodes
  }

  /** Turn the second factor off. Needs the account's password. */
  async mfaDisable(password: string): Promise<void> {
    await this.client.send(this.authUrl('auth-mfa-disable'), {
      method: 'POST',
      body: { password },
      noRetry: true,
    })
  }

  /**
   * The URL that starts a provider sign-in. Navigate the browser to it, or open it
   * with React Native's `WebBrowser.openAuthSessionAsync`.
   *
   * `redirect` is the app origin the session comes back to and must be in the
   * server's CORS allowlist; it defaults to `location.origin` where there is one.
   */
  authWithOAuth2(provider: string, redirect = browserLocation()?.origin): string {
    if (!redirect) throw new Error('LazyPock: pass the redirect origin')
    return this.client.buildUrl(this.authUrl(`auth-oauth2/${encodeURIComponent(provider)}`), {
      redirect,
    })
  }

  /**
   * The landing page of the sign-in: read the fragment the server appended (`url`
   * defaults to `location.href`; pass what React Native's auth session resolved
   * with), save the session and load its record. Throws `ClientResponseError` on
   * an `#error=` fragment.
   */
  async authWithOAuth2Complete(url = browserLocation()?.href): Promise<AuthResult> {
    if (!url) throw new Error('LazyPock: pass the URL the app was opened with')
    const params = new URLSearchParams(url.split('#')[1] ?? '')
    const error = params.get('error')
    if (error) throw new ClientResponseError(400, error)
    const mfaToken = params.get('mfa')
    if (mfaToken) return { mfaToken, mfaRequired: true }
    const token = params.get('auth')
    if (!token) throw new ClientResponseError(400, 'no sign-in in the URL')
    // The fragment carries the token only; the record has to be fetched.
    this.client.authStore.save(token, null, this.name)
    return { token, record: await this.authSession() }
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

/** `location` without depending on DOM type names (absent in Node/Bun). */
function browserLocation(): { origin?: string; href?: string } | undefined {
  return (globalThis as { location?: { origin?: string; href?: string } }).location
}

/** The field of `record` whose value is `filename`. */
function findFileField(record: Record<string, unknown>, filename: string): string | undefined {
  for (const [key, value] of Object.entries(record)) {
    if (value === filename) return key
    if (Array.isArray(value) && value.includes(filename)) return key
  }
  return undefined
}
