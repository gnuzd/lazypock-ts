# SDK reference

Install, generate types, then query. Everything here matches `lazypock-ts/src`.

```sh
bun add lazypock   # or npm install lazypock
```

```ts
import { LazyPock, ClientResponseError } from 'lazypock'

const pb = new LazyPock('https://api.example.com')
```

The constructor takes `(baseUrl = '/', options)`, where `options` is
`{ authStore?, apiKey?, beforeSend?, afterSend? }`. A bare storage object is accepted
in place of the options bag: `new LazyPock(url, store)`.

| Option | Effect |
| --- | --- |
| `authStore` | where the session lives; default `LocalAuthStore` (`localStorage`, memory when absent) |
| `apiKey` | only used by `schema()`; records and auth always use `authStore` |
| `beforeSend(url, options)` | runs before every request; mutate the pair (add a header) |
| `afterSend(response, data)` | runs after every response, before the payload is returned |

## Records

```ts
const posts = pb.collection('posts')

await posts.getList(1, 30)                 // {page, perPage, totalItems, totalPages, items}
await posts.getFullList({ sort: '-created' }) // walks every page, 1000 at a time (clamped to 200/page)
await posts.getFirstListItem("slug = 'hi'") // throws 404 when nothing matches
await posts.getOne(id)
await posts.create({ title: 'hello' })
await posts.update(id, { title: 'hi' })
await posts.delete(id)                      // true
```

`client.collection(name)` is cached — call it on every render. `perPage` is clamped by
the server to 1–200. `getList`'s signature is `(page = 1, perPage = 30, options)`.

`select()` narrows every later read of that collection:

```ts
const slim = await posts.select('id', 'title').getList(1, 30) // fields=id,title
```

### Filters

A raw expression, or a builder whose field names autocomplete:

```ts
await posts.getFullList({ filter: "status = 'draft' && views > 10" })

await posts.getFullList({
  filter: (w) => w('status').eq('draft').and(w('views').gt(10)),
})
```

The builder has `eq`, `ne`, `gt`, `ge`, `lt`, `le`, `contains`, `notContains`, and
combines with `.and(...)` / `.or(...)`. `Filter` and `field` are exported if you want
to build one outside an option.

### Sort, expand, fields

```ts
await posts.getList(1, 30, { sort: '-created,title' })       // or ['-created', 'title']
await posts.getList(1, 30, { expand: ['author', 'author.email'] })
await posts.getList(1, 30, { fields: 'id,title' })
```

An expansion comes back under `record.expand`, keyed by the relation field; a dotted
name returns the related record with only those columns. `undefined` options are
dropped from the query string.

## Types

The SDK ships no knowledge of your collections. An API key reads the schema and
nothing else, which is what codegen needs.

```sh
npx lazypock --url http://localhost:8000 --apikey lazypock_… --out src/lazypock.types.ts
```

`--url`, `--apikey`, `--out` (default `lazypock.types.ts`) and `--package` (default
`lazypock`) also read `LAZYPOCK_URL`, `LAZYPOCK_API_KEY`, `LAZYPOCK_OUT` and
`LAZYPOCK_PACKAGE`. A trailing `/api` is stripped, so a PocketBase-style URL works.
From code:

```ts
import { writeFileSync } from 'node:fs'
import { LazyPock, generateTypes } from 'lazypock'

const pb = new LazyPock('https://api.example.com', { apiKey: 'lazypock_…' })
writeFileSync('lazypock.types.ts', generateTypes(await pb.schema()))
```

The file has one `<Collection>Record` type per collection, a `Collections` map,
`QueryFields` / `Expands` maps, a `createClient()` factory, and a `declare module`
block that teaches the package your collections. Import it once (it has no runtime
cost):

```ts
import './lazypock.types'

const posts = pb.collection('posts')        // checked + suggested
const [post] = await posts.getFullList()    // post.title is a string
```

- An unknown collection name is a compile error.
- `select`, `sort` and `filter` accept only that collection's columns — hidden ones
  included, since they still filter — or a dotted relation column.
- `expand` takes relation fields; the result is typed as the target record (an array
  for multi-relations).
- Credentials and hidden columns are left out of the record types, mirroring what the
  records API returns.
- `Expanded<PostsRecord, Expands['posts']>` is the record plus what `expand` added,
  for annotating state without `any`.

Without the generated file nothing breaks: any name compiles and records are
`RecordModel` (`id`, `created`, `updated`, plus an index signature).

## Auth

```ts
const users = pb.collection('users')

await users.authWithPassword('ada@example.com', 'secret')
pb.authStore.record
pb.authStore.token
await users.authRefresh()
await users.authSession()
await users.signOut()
```

Also on an auth collection: `requestVerification()`, `confirmVerification(token)`,
`requestPasswordReset(email)`, `confirmPasswordReset(token, password, passwordConfirm)`.
Sign-up is a normal `create` carrying `password`.

### Second factor

`authWithPassword` returns `{ token, record }` — or, for an account with a confirmed
second factor, `{ mfaToken, mfaRequired: true }` and saves nothing. Narrow with
`isMfaChallenge` and spend the token:

```ts
import { isMfaChallenge } from 'lazypock'

const result = await users.authWithPassword(email, password)
if (isMfaChallenge(result)) {
  await users.authWithMfa(result.mfaToken, code) // TOTP or a recovery code; saves the session
}
```

Enrolment needs a session; `mfaEnroll` can be retried until `mfaConfirm` accepts a
code, and `mfaDisable` needs the account's password:

```ts
const { secret, uri } = await users.mfaEnroll() // put `uri` in a QR code
const codes = await users.mfaConfirm(code)      // one-time recovery codes
await users.mfaDisable(password)
```

### Email codes

```ts
await users.requestOtp(email)          // answers whether or not the address exists
await users.authWithOtp(code, email?)  // `email` only clears its rate limit; may be a challenge
```

### OAuth2

```ts
// Navigate the browser (or `WebBrowser.openAuthSessionAsync`) to the returned URL.
const url = users.authWithOAuth2('google', 'https://app.example.com')

// On the page the server sent the browser back to (defaults to `location.href`;
// in React Native pass the URL the auth session resolved with).
const auth = await users.authWithOAuth2Complete()
```

The redirect must be an origin in the server's CORS allowlist. The session arrives in
the URL fragment as `#auth=<token>` (or `#mfa=<token>` for a second-factor account,
or `#error=<reason>`, which throws `ClientResponseError`). The fragment holds no
record, so `authWithOAuth2Complete` loads it with `auth-session`; the returned
`record` is `null` if that call fails.

**Sessions refresh themselves.** Lazypock tokens are opaque, so the SDK cannot read an
expiry. Two things keep a user signed in: the server renews the session on every
authenticated request (only an idle session expires), and when a request does come
back `401` the client calls `auth-refresh`, saves the rotated token and replays the
request once. The rejected request never reached the database, so a replay cannot
double-write. If the refresh is rejected too, the store is cleared. Auth endpoints
never retry, so a wrong password cannot rotate a live session. Pass `noRetry: true` to
`send()` to handle `401` yourself.

`authStore.collection` remembers which collection minted the session — the only way a
rehydrated store knows where to refresh. `BaseAuthStore` persists it for you.

React Native (or anything async):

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

Any object with `token`, `record`, `collection`, `isValid`, `save`, `clear` and
`onChange` works; extend `BaseAuthStore` to add your own storage.

## Realtime

```ts
const off = pb.collection('posts').subscribe('*', (event) => {
  event.action // 'create' | 'update' | 'delete'
  event.record // the row, as the trigger saw it
})
off()

pb.collection('posts').unsubscribe()
```

A topic is `'*'` or one action (`'create'`, `'update'`, `'delete'`); on a delete,
`record` is `{id}`. One shared SSE connection serves every
subscription; it reconnects with backoff and again whenever the auth store changes,
so a rotated token is picked up. While it is open, writes carry `X-Connection-Id` so
the writer's own stream skips its own changes. `pb.realtime.id` is that connection id.

## Files

A record's file field holds the **name**; the bytes live in the file store. Upload
first, then write the name — the create/update attaches a library upload to the
record:

```ts
const uploaded = await pb.upload(new File([bytes], 'cover.png', { type: 'image/png' }))
await posts.create({ title: 'hello', cover: uploaded.name })

// Attach to an existing record's field directly (all three options or none).
await pb.upload(file, { collection: 'posts', record: post.id, field: 'cover' })
```

`upload` returns `{ id, name, mime, size, width, height, url }` (`width`/`height` are
`null` for non-images). React Native's `{ uri, name, type }` FormData value is accepted
instead of a `Blob`. Reading is:

```ts
const url = posts.getFileUrl(post, 'cover.png')            // /api/files/posts/<id>/cover/<name>
posts.getFileUrl(post, 'cover.png', { size: '400x400' })    // a resized variant
```

`getFileUrl` looks the name up in the record's file fields and throws when it is not
one — a guard against building a URL from a name the record does not hold. `size` is
`WxH`, each side 1–4000.

## Raw requests

```ts
await pb.send('/api/collections/posts/records', {
  query: { filter: "status = 'draft'" },
  method: 'GET',
})
```

`send(path, { method, body, query, headers, noRetry, …RequestInit })` is the one
request path: a plain object or array body is JSON-encoded, anything else
(`FormData`, `Blob`) is sent as-is, and `undefined`/`''` query values are dropped. The
`{code, message, data}` envelope is unwrapped, so you get `data`.

## API reference

| Export | What it is |
| --- | --- |
| `LazyPock` (default too) | the client: `collection()`, `upload()`, `schema()`, `send()`, `buildUrl()`, `headers()`, `refreshAuth()`, `authStore`, `realtime`, `beforeSend`, `afterSend` |
| `RecordCollection` | `getList`, `getFullList`, `getFirstListItem`, `getOne`, `create`, `update`, `delete`, `select`, `getFileUrl`, the auth methods (`authWithPassword`, `authWithOtp`, `authWithMfa`, `authWithOAuth2`, `authWithOAuth2Complete`, `mfaEnroll`, `mfaConfirm`, `mfaDisable`, …), `subscribe`, `unsubscribe` |
| `RealtimeService` | `subscribe(collection, topic, cb)`, `unsubscribe(collection?, topic?)`, `id` |
| `BaseAuthStore`, `LocalAuthStore`, `AsyncAuthStore`, `AUTH_STORAGE_KEY` | session stores |
| `Filter`, `field` | the filter builder |
| `isMfaChallenge` | narrows an auth result to the second-factor challenge |
| `generateTypes(collections, { packageName? })` | the codegen function |
| `ClientResponseError` | `status`, `message`, `data` |
| types | `RecordModel`, `AuthModel`, `AuthRecord`, `AuthResult`, `MfaChallenge`, `MfaEnrollment`, `UploadedFile`, `UploadInput`, `ListResult`, `CollectionSchema`, `RealtimeEvent`, `UnsubscribeFunc`, … |

`example`: a complete app is a `new LazyPock(url)` plus `pb.collection(name)` calls —
there is no init, no plugin layer and no admin client to configure.
