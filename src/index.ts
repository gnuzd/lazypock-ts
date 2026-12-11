export { LazyPock, type ClientOptions, type SendOptions } from './client'
export { generateTypes } from './typegen'
export { Filter, field, type FieldFilter, type FilterBuilder, type FilterValue } from './filter'
export { RecordCollection } from './collection'
export { ClientResponseError } from './errors'
export { RealtimeService, type RealtimeClient } from './realtime'
export {
  AsyncAuthStore,
  BaseAuthStore,
  LocalAuthStore,
  AUTH_STORAGE_KEY,
  type AsyncAuthStoreOptions,
  type AuthStore,
} from './stores'
export type {
  AuthModel,
  AuthRecord,
  CollectionQueryFields,
  CollectionSchema,
  CollectionTypes,
  Dotted,
  Expanded,
  Expansion,
  FileUrlOptions,
  FullListOptions,
  GetListOptions,
  KnownNames,
  ListResult,
  RealtimeAction,
  RealtimeEvent,
  RealtimeMessage,
  RealtimeTopic,
  RecordModel,
  RecordQueryOptions,
  SchemaField,
  UnsubscribeFunc,
} from './types'

export { LazyPock as default } from './client'
