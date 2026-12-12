# lazypock

TypeScript SDK for the Lazypock server. Records, end-user auth,
realtime (SSE) and file URLs. Zero runtime dependencies; works in the browser,
Bun/Node and React Native.

Scope is deliberately the **end-user** surface: there is no collection admin,
backups, logs, crons or superuser/device auth here — those belong to Studio.
Auth is end-user only.

## Install

```sh
bun add lazypock
```

## Use

```ts
import { LazyPock } from 'lazypock'

const pb = new LazyPock('https://api.example.com')

// records
const posts = pb.collection('posts')
const list = await posts.getList(1, 30, { filter: "status = 'draft'", sort: '-created' })
const post = await posts.getOne(list.items[0].id)
await posts.create({ title: 'hello' })
await posts.update(post.id, { title: 'hi' })
await posts.delete(post.id)

// only some columns (the response is typed with just those)
const slim = await posts.select('id', 'title').getList(1, 30)

// filters either as a raw string or built inline with autocompleted fields
await posts.getFullList({ filter: (w) => w('status').eq('draft').and(w('views').gt(10)) })
await posts.getFullList({ sort: ['-created', 'title'] })

// relations: ids stay put, the records come back under `expand`
const withAuthor = await posts.getList(1, 30, { expand: ['author'] })
withAuthor.items[0].expand?.author?.name
// a dotted name keeps only those columns of the related record
await posts.getList(1, 30, { expand: ['author.email'] })

// end-user auth
await pb.collection('users').authWithPassword('me@example.com', 'secret')
pb.authStore.record
pb.authStore.token
await pb.collection('users').signOut()

// realtime
const off = posts.subscribe('*', (event) => {
  console.log(event.action, event.record) // create | update | delete
})
off()

// files: upload first, then a record's file field holds the name
const uploaded = await pb.upload(new File([bytes], 'cover.png'))
await posts.update(post.id, { cover: uploaded.name })
posts.getFileUrl(post, 'cover.png', { size: '400x400' })
```

Every call throws `ClientResponseError` on failure:

```ts
import { ClientResponseError } from 'lazypock'

try {
  await posts.create({ title: '' })
} catch (e) {
  if (e instanceof ClientResponseError) console.log(e.status, e.message, e.data)
}
```

## Generate types

An API key (Studio → Settings) reads the schema and nothing else, which is all type
generation needs. Point the CLI at the server:

```sh
npx lazypock --url http://localhost:8000 --apikey lazypock_…
# wrote lazypock.types.ts from 3 collection(s)

npx lazypock --url http://localhost:8000/api --apikey lazypock_… --out src/lazypock.types.ts
```

Or from code, into whatever you like:

```ts
import { writeFileSync } from 'node:fs'
import { LazyPock, generateTypes } from 'lazypock'

const pb = new LazyPock('https://api.example.com', { apiKey: 'lazypock_…' })
writeFileSync('lazypock.types.ts', generateTypes(await pb.schema()))
```

(The same CLI is `bun run generate` in this repo.)

The module has one `<Collection>Record` type per collection, a `Collections` map, and a
`declare module` block that teaches the package your collections — so no factory and no
generic parameter are needed, just import the file once (anywhere in the program):

```ts
import './lazypock.types' // no runtime cost, e.g. in your entry file

const posts = pb.collection('posts') // name checked + suggested
const [post] = await posts.getFullList({ sort: ['-created'] })
post.title // string

posts.select('id', 'title').getFullList() // fields=id,title; records typed without the rest
await posts.getFullList({ filter: (w) => w('status').eq('draft') }) // only real columns
const page = await posts.getList(1, 30, { expand: ['author'] }) // expand.author: UsersRecord
```

An unknown collection name is a compile error; `select()`, `sort` and `filter` accept only
the columns that collection has (hidden ones included, since they still filter), or a relation's
own column (`sort: ['-author.email']`). `expand`
takes the collection's relation fields — bare or dotted (`'author.email'`) — and comes back
as the target record type (an array for multi-relations, missing when the caller may not
view the target; a dotted name is typed as the full record, the server returns fewer
columns).
For your own state, `Expanded<PostsRecord, Expands['posts']>` is the record plus what
`expand` added — `Expanded<...>[]` annotates a list of rows without `any`. `Expands` is
keyed by the collection you expand *from*, so a `posts.user` relation to `test` is
`Expands['posts'].user: TestRecord` (`Expands['test']` is `test`'s own relations, usually
`{}`). After a `select(...)`, narrow the record too:
`Expanded<Pick<PostsRecord, 'id' | 'user'>, Expands['posts']>`.
`createClient()` is exported too, for code that prefers a factory — it is typed straight
from that file, so it works even if the file sits outside your `tsconfig` `include`:

```ts
import { createClient } from './lazypock.types'

const pb = createClient({ baseUrl: 'https://api.example.com' }) // same options as the constructor
```

Put the generated file inside your `tsconfig` `include` (e.g. `src/lazypock.types.ts`) so
`new LazyPock()` picks up the `declare module` block as well.

Without generated types nothing breaks: `collection()` takes any name and records are
`RecordModel` (an index signature, so any column compiles).

Hidden fields and credentials (`verified`, `password_hash`, …) are left out of the record
types: they mirror what the records API returns. An API key is scoped to the schema, so
records and auth still go through `authStore`.

## Auth in React Native

The default store is `localStorage` (memory when absent). For anything async,
pass an `AsyncAuthStore`:

```ts
import AsyncStorage from '@react-native-async-storage/async-storage'
import { AsyncAuthStore, LazyPock } from 'lazypock'

const authStore = new AsyncAuthStore({
  save: (serialized) => AsyncStorage.setItem('lazypock', serialized),
  clear: () => AsyncStorage.removeItem('lazypock'),
  initial: await AsyncStorage.getItem('lazypock'),
})

const pb = new LazyPock('https://api.example.com', { authStore })
```

Any object with `token` / `record` / `collection` / `isValid` / `save` / `clear` /
`onChange` can be passed instead; implement `BaseAuthStore` to add your own storage.

## Notes

- **Sessions refresh themselves.** Lazypock tokens are opaque (the server keeps only
  their hash), so the SDK cannot read an expiry. Two things keep a signed-in user
  signed in: the server renews the session on every authenticated request (so only an
  idle one expires), and when a request does come back `401` the client calls
  `auth-refresh`, saves the rotated token and replays the request once. Because lazypock resolves auth before the handler runs, the rejected
  request never reached the database — replaying it cannot double-write. If the
  refresh is itself rejected the session is really gone and the store is cleared.
  Auth endpoints never retry, so a wrong password can't rotate a live session.
  Pass `noRetry: true` to `send()` to handle `401` yourself.
- **`authStore.collection`** remembers which auth collection minted the session — the
  only way a rehydrated store knows where to refresh. Custom stores must persist it
  alongside the token and record (`BaseAuthStore` does this for you).
- **Realtime uses one shared SSE connection** and reconnects with backoff. It
  reconnects whenever the store changes, so a rotated token is picked up. While it is
  open, writes carry `X-Connection-Id` so the writer's own stream skips its changes.
- **Sign-up** is a normal `create` on an auth collection carrying a `password`.
- **Second factor, email codes and OAuth2** are SDK calls too. `authWithPassword`
  returns `{ mfaToken, mfaRequired: true }` for an account with a confirmed second
  factor (`isMfaChallenge` narrows it) to spend with `authWithMfa`; `requestOtp` /
  `authWithOtp` are the mailed-code flow; `mfaEnroll` / `mfaConfirm` / `mfaDisable`
  manage the authenticator. `authWithOAuth2(provider, redirect)` returns the URL to
  send the browser to, and `authWithOAuth2Complete(url?)` reads the fragment the
  server sent back — in React Native pass the URL the auth session resolved with.
- **File uploads** are `pb.upload(file, { collection?, record?, field? })`. Without a
  target the file lands in the media library and the returned `name` is what a
  record's file field holds — upload, then create/update to attach it. With all
  three targets it belongs to that record's field at once. `getFileUrl` builds the
  read URL.

## Development

```sh
bun test          # unit tests
bun run typecheck
bun run build     # dist/index.js (ESM) + dist/index.cjs (CJS) + dist/*.d.ts
```

Publishing runs `prepublishOnly` → build, and ships `dist/` only.
