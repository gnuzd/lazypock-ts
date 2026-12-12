import type { Filter, FilterBuilder } from './filter'

/** A stored record. System fields plus whatever fields the collection defines. */
export interface RecordModel {
  id: string
  created: string
  updated: string
  [key: string]: unknown
}

/** A record from an auth collection (`type: "auth"`). */
export type AuthRecord = RecordModel

export type UnsubscribeFunc = () => void

/** Headers accepted by `client.headers()` without depending on DOM-only type names. */
export type HeadersInitLike = Headers | Record<string, string> | [string, string][]

export interface ListResult<T> {
  page: number
  perPage: number
  totalItems: number
  totalPages: number
  items: T[]
}

/**
 * Options shared by the list/get endpoints. `Q` is the collection's queryable columns,
 * `X` its relations (what `expand` accepts and adds).
 */
export interface RecordQueryOptions<
  Q extends string = string,
  X extends Record<string, unknown> = Record<string, unknown>,
> {
  /**
   * A raw expression (`"status = 'draft' && views > 10"`), or a builder whose field
   * names autocomplete: `filter: (w) => w('status').eq('draft').and(w('views').gt(10))`.
   */
  filter?: string | ((w: FilterBuilder<Q>) => Filter)
  /** `-` prefix for descending, e.g. `"-created,title"` or `['-created', 'title']`. */
  sort?: string | readonly (Q | `-${Q}` | Dotted<X> | `-${Dotted<X>}`)[]
  /** Comma-separated columns to return; `id` is always included. */
  fields?: string
  /**
   * Relations to fill in: `expand: ['author']` gives every record an
   * `expand.author` holding that record, while the id stays in `record.author`.
   * A dotted name (`'author.name'`) keeps only those columns of the related record.
   */
  expand?: readonly Dotted<X>[]
}

/** `'author'` or `'author.name'` — a relation, optionally narrowed to its columns. */
export type Dotted<X extends Record<string, unknown>> = {
  [K in keyof X & string]: K | `${K}.${keyof X[K] & string}`
}[keyof X & string]

/** What `expand` adds to a record, by field name. Absent when nothing was asked. */
export type Expansion<X extends Record<string, unknown> = Record<string, unknown>> = {
  expand?: Partial<X>
}

/**
 * A record with its expansions, for annotating your own state:
 * `Expanded<PostsRecord, Expands['posts']>`.
 */
export type Expanded<
  T,
  X extends Record<string, unknown> = Record<string, unknown>,
> = T & Expansion<X>

export interface GetListOptions<
  Q extends string = string,
  X extends Record<string, unknown> = Record<string, unknown>,
> extends RecordQueryOptions<Q, X> {}

export interface FullListOptions<
  Q extends string = string,
  X extends Record<string, unknown> = Record<string, unknown>,
> extends RecordQueryOptions<Q, X> {
  /** Records fetched per request while paging. Defaults to 1000. */
  batch?: number
}

/**
 * Filled by the generated module (`declare module 'lazypock'`): collection name to
 * record type. Empty in a project that has not run the codegen yet, which is why
 * `KnownNames` then falls back to any string.
 */
export interface CollectionTypes {}

/** Filled the same way: collection name to the columns filter/sort/select accept. */
export interface CollectionQueryFields {}

/** Filled the same way: collection name to the relations `expand` accepts. */
export interface CollectionExpandFields {}

/** Known names when types were generated, any string otherwise. */
export type KnownNames = keyof CollectionTypes extends never ? string : keyof CollectionTypes

export type RecordOf<K extends string> = K extends keyof CollectionTypes
  ? CollectionTypes[K] extends { id: string }
    ? CollectionTypes[K]
    : RecordModel
  : RecordModel

export type QueryFieldsOf<K extends string> = K extends keyof CollectionQueryFields
  ? CollectionQueryFields[K] extends string
    ? CollectionQueryFields[K]
    : string
  : string

export type ExpandFieldsOf<K extends string> = K extends keyof CollectionExpandFields
  ? CollectionExpandFields[K] extends Record<string, unknown>
    ? CollectionExpandFields[K]
    : Record<string, unknown>
  : Record<string, unknown>

export interface FileUrlOptions {
  /** Image variant suffix, e.g. `"200x0"`, `"thumb"`. */
  size?: string
}

export type { FieldFilter, Filter, FilterBuilder, FilterValue } from './filter'

/** The `{token, record}` pair an auth call returns and the store keeps. */
export interface AuthModel {
  token: string
  record: AuthRecord | null
}

/**
 * A first factor passed but the account has a confirmed second factor: spend
 * `mfaToken` with `authWithMfa` to finish signing in.
 */
export interface MfaChallenge {
  mfaToken: string
  mfaRequired: true
}

/** What a first-factor sign-in answers: a session, or the second-factor challenge. */
export type AuthResult = AuthModel | MfaChallenge

/** Narrows a sign-in result to the challenge that still needs the second factor. */
export function isMfaChallenge(result: AuthResult): result is MfaChallenge {
  return (result as MfaChallenge).mfaRequired === true
}

/** What `mfaEnroll` returns: the secret, and the `otpauth://` URI a QR code holds. */
export interface MfaEnrollment {
  secret: string
  uri: string
}

/** A file after upload; the record field holds `name`. */
export interface UploadedFile {
  id: string
  name: string
  mime: string
  size: number
  width: number | null
  height: number | null
  /** `/api/files/…`, the same shape `getFileUrl` builds. */
  url: string
}

/** Where an upload goes: a library file (no target) or one record's field. */
export interface UploadOptions {
  collection?: string
  record?: string
  field?: string
}

/** A `Blob`/`File`, or React Native's `{uri, name, type}` FormData value. */
export type UploadInput =
  | Blob
  | { uri: string; name?: string; type?: string }

/** One field, as `GET /api/collections` describes it. */
export interface SchemaField {
  name: string
  type: string
  required?: boolean
  /** Never returned by the records API. */
  hidden?: boolean
  /** Built in, or an auth collection's own column. */
  system?: boolean
  options?: { maxSelect?: number; values?: string[] } & Record<string, unknown>
}

/** One collection, as `GET /api/collections` describes it. */
export interface CollectionSchema {
  id: string
  name: string
  type: 'base' | 'auth' | 'view'
  fields?: SchemaField[]
  rules?: Record<string, unknown>
  options?: Record<string, unknown>
}

export type RealtimeAction = 'create' | 'update' | 'delete'
export type RealtimeTopic = RealtimeAction | '*'

/** What a subscription callback receives. On delete, `record` is `{id}`. */
export interface RealtimeEvent<T = RecordModel> {
  action: RealtimeAction
  record: T
}

/** The raw SSE payload the server sends, before it is narrowed to `RealtimeEvent`. */
export interface RealtimeMessage<T = RecordModel> {
  collection: string
  id: string
  record?: T
}
