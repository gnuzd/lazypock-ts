# TypeScript SDK

`lazypock` is the TypeScript client for a Lazypock server: records, end-user auth
(password, email code, second factor, OAuth2), realtime over SSE and file uploads and
URLs. Zero runtime dependencies; it works in the browser,
Bun, Node 18+ and React Native.

It is the **end-user** surface only. Collections admin, backups, logs, crons and the
Studio's device auth are not in it — Studio speaks gRPC for those, and the one
schema read an API key allows (`client.schema()`).

```sh
bun add lazypock      # or: npm install lazypock
```

## Quick start

```ts
import { LazyPock } from 'lazypock'

const pb = new LazyPock('https://api.example.com')

const posts = pb.collection('posts')

const page = await posts.getList(1, 30, { sort: '-created' })
const post = await posts.getOne(page.items[0].id)
await posts.create({ title: 'hello' })
await posts.update(post.id, { title: 'hi' })
await posts.delete(post.id)
```

Sign a user in and the session is kept for you:

```ts
await pb.collection('users').authWithPassword('ada@example.com', 'secret')
pb.authStore.record // the signed-in record
pb.authStore.token  // the opaque session token
```

An account with a second factor answers `{ mfaToken, mfaRequired: true }` instead —
narrow with `isMfaChallenge` and call `authWithMfa`. Email codes and OAuth2 are
`requestOtp`/`authWithOtp` and `authWithOAuth2`/`authWithOAuth2Complete`.

Upload a file and put its name in a record:

```ts
const uploaded = await pb.upload(new File([bytes], 'cover.png'))
await posts.update(post.id, { cover: uploaded.name })
```

Watch a collection:

```ts
const off = posts.subscribe('*', (event) => {
  console.log(event.action, event.record) // create | update | delete
})
off()
```

Every method throws `ClientResponseError` with the server's `status`, `message` and
`data`.

Next: [the full guide](/sdk/typescript) — queries, typing, auth, realtime, files.
