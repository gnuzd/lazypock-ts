import type { AuthRecord, UnsubscribeFunc } from './types'

/**
 * Where the session lives. Pass your own to `new LazyPock(url, { authStore })`
 * to persist somewhere other than the browser (React Native, tests, SSR).
 */
export interface AuthStore {
  readonly token: string
  readonly record: AuthRecord | null
  /**
   * The auth collection the session belongs to (`users`, ...). Needed to refresh
   * it, since a token is only valid for the collection that minted it.
   */
  readonly collection: string
  /**
   * Whether a token is present. Lazypock tokens are opaque (the server keeps only
   * their hash), so expiry is not knowable here — the client refreshes a stale
   * token when a request comes back 401.
   */
  readonly isValid: boolean
  save(token: string, record: AuthRecord | null, collection?: string): void
  clear(): void
  /** Called on every save/clear. Returns an unsubscribe function. */
  onChange(cb: (token: string, record: AuthRecord | null) => void): UnsubscribeFunc
}

type Listener = (token: string, record: AuthRecord | null) => void

/** What the store persists: the auth response plus the collection that minted it. */
interface StoredSession {
  token: string
  record: AuthRecord | null
  collection: string
}

/** Shared behaviour; subclasses only decide where the bytes go. */
export abstract class BaseAuthStore implements AuthStore {
  protected _token = ''
  protected _record: AuthRecord | null = null
  protected _collection = ''
  private listeners = new Set<Listener>()

  get token(): string {
    return this._token
  }

  get record(): AuthRecord | null {
    return this._record
  }

  get collection(): string {
    return this._collection
  }

  get isValid(): boolean {
    return this._token !== ''
  }

  save(token: string, record: AuthRecord | null, collection?: string): void {
    this._token = token
    this._record = record
    if (collection) this._collection = collection
    this._persist()
    this._notify()
  }

  clear(): void {
    this._token = ''
    this._record = null
    this._collection = ''
    this._unpersist()
    this._notify()
  }

  onChange(cb: Listener): UnsubscribeFunc {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }

  protected _notify(): void {
    for (const cb of this.listeners) cb(this._token, this._record)
  }

  /** Load a session read back from storage. */
  protected restore(session: StoredSession): void {
    this._token = session.token
    this._record = session.record
    this._collection = session.collection
  }

  /** The bytes a subclass writes to storage. */
  protected serialize(): StoredSession {
    return { token: this._token, record: this._record, collection: this._collection }
  }

  protected abstract _persist(): void
  protected abstract _unpersist(): void
}

/** Minimal shape of the Web Storage API, without depending on DOM types. */
interface KVStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export const AUTH_STORAGE_KEY = 'lazypock_auth'

function readModel(raw: string | null | undefined): StoredSession | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredSession>
    if (parsed && typeof parsed.token === 'string') {
      return {
        token: parsed.token,
        record: parsed.record ?? null,
        collection: typeof parsed.collection === 'string' ? parsed.collection : '',      }
    }
  } catch {
    // a corrupt value is treated as no session
  }
  return null
}

/** Default store: `localStorage` when available, otherwise memory only. */
export class LocalAuthStore extends BaseAuthStore {
  constructor(private readonly key = AUTH_STORAGE_KEY) {
    super()
    const stored = readModel(this.storage()?.getItem(this.key))
    if (stored) this.restore(stored)
  }

  private storage(): KVStorage | null {
    try {
      return (globalThis as { localStorage?: KVStorage }).localStorage ?? null
    } catch {
      return null
    }
  }

  protected _persist(): void {
    this.storage()?.setItem(this.key, JSON.stringify(this.serialize()))
  }

  protected _unpersist(): void {
    this.storage()?.removeItem(this.key)
  }
}

export interface AsyncAuthStoreOptions {
  /** Persist the serialized session (e.g. `AsyncStorage.setItem`). */
  save: (serialized: string) => void | Promise<void>
  /** Remove the serialized session. */
  clear: () => void | Promise<void>
  /** The serialized session to start from, e.g. `await AsyncStorage.getItem(...)`. */
  initial?: string | null
}

/** For React Native and anything else with async storage. */
export class AsyncAuthStore extends BaseAuthStore {
  constructor(private readonly options: AsyncAuthStoreOptions) {
    super()
    const stored = readModel(options.initial)
    if (stored) this.restore(stored)
  }

  protected _persist(): void {
    void this.options.save(JSON.stringify(this.serialize()))
  }

  protected _unpersist(): void {
    void this.options.clear()
  }
}
