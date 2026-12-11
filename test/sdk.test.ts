import { afterEach, expect, test } from 'bun:test'

import {
  ClientResponseError,
  LazyPock,
  LocalAuthStore,
  field,
  generateTypes,
} from '../src/index'
import type { CollectionSchema } from '../src/index'
import { parseFrame } from '../src/realtime'

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

function respond(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ code: status, message: status === 200 ? 'OK' : 'err', data }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

test('send unwraps the envelope, builds the url and adds the bearer token', async () => {
  let url = ''
  let header = ''
  const store = new LocalAuthStore()
  store.save('tok', { id: 'u1', created: '', updated: '' })
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    url = String(input)
    header = new Headers(init?.headers).get('Authorization') ?? ''
    return respond({ id: 'r1', title: 'hi', created: '', updated: '' })
  }) as unknown as typeof fetch

  const pb = new LazyPock('https://api.test/', { authStore: store })
  const record = await pb.collection('posts').getOne('r1')

  expect(record).toMatchObject({ id: 'r1', title: 'hi', created: '', updated: '' })
  expect(url).toBe('https://api.test/api/collections/posts/records/r1')
  expect(header).toBe('Bearer tok')
})

test('a failed request throws ClientResponseError carrying the server message', async () => {
  globalThis.fetch = (async () => respond({}, 404)) as unknown as typeof fetch
  const pb = new LazyPock('https://api.test')

  const error = await pb.collection('posts').getOne('x').catch((e: unknown) => e)
  expect(error).toBeInstanceOf(ClientResponseError)
  expect((error as ClientResponseError).status).toBe(404)
  expect((error as ClientResponseError).message).toBe('err')
})

test('getList sends query params and computes totalPages', async () => {
  let url = ''
  globalThis.fetch = (async (input: string | URL) => {
    url = String(input)
    return respond({ page: 2, perPage: 10, totalItems: 25, items: [] })
  }) as unknown as typeof fetch

  const pb = new LazyPock('https://api.test')
  const result = await pb.collection('posts').getList(2, 10, { filter: "a = 'b'", sort: '-created' })

  expect(url).toBe(
    "https://api.test/api/collections/posts/records?sort=-created&filter=a+%3D+%27b%27&page=2&perPage=10",
  )
  expect(result.totalPages).toBe(3)
})

test('authWithPassword saves the returned session to the store', async () => {
  globalThis.fetch = (async () =>
    respond({ token: 't', record: { id: 'u1', created: '', updated: '' } })) as unknown as typeof fetch

  const pb = new LazyPock('https://api.test')
  await pb.collection('users').authWithPassword('a@b.c', 'pw')

  expect(pb.authStore.token).toBe('t')
  expect(pb.authStore.record?.id).toBe('u1')
  expect(pb.authStore.isValid).toBe(true)
})

test('the store notifies listeners on save and clear', () => {
  const store = new LocalAuthStore()
  const seen: string[] = []
  const off = store.onChange((token) => seen.push(token))

  store.save('a', null)
  store.clear()
  off()
  store.save('b', null)

  expect(seen).toEqual(['a', ''])
})

test('LocalAuthStore persists across instances', () => {
  const map = new Map<string, string>()
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })

  const first = new LocalAuthStore()
  first.save('tok', { id: 'u', created: '', updated: '' }, 'users')
  const reloaded = new LocalAuthStore()
  expect(reloaded.token).toBe('tok')
  // the collection rides along, so a rehydrated store still knows what to refresh
  expect(reloaded.collection).toBe('users')

  first.clear()
  expect(new LocalAuthStore().token).toBe('')
  delete (globalThis as { localStorage?: unknown }).localStorage
})

test('getFileUrl finds the field that holds the file', () => {
  const pb = new LazyPock('https://api.test')
  const record = { id: 'r1', created: '', updated: '', cover: 'pic.png' }

  expect(pb.collection('posts').getFileUrl(record, 'pic.png')).toBe(
    'https://api.test/api/files/posts/r1/cover/pic.png',
  )
  expect(pb.collection('posts').getFileUrl(record, 'pic.png', { size: '200x0' })).toBe(
    'https://api.test/api/files/posts/r1/cover/pic.png/200x0',
  )
  expect(() => pb.collection('posts').getFileUrl(record, 'nope.png')).toThrow()
})

test('parseFrame reads event/data lines and skips keep-alive comments', () => {
  expect(parseFrame('event: create\ndata: {"a":1}')).toEqual({
    event: 'create',
    data: '{"a":1}',
  })
  expect(parseFrame(': keep-alive')).toEqual({ event: 'message', data: null })
})

test('a 401 refreshes the session and replays the request with the new token', async () => {
  const store = new LocalAuthStore()
  store.save('stale', { id: 'u1', created: '', updated: '' }, 'users')
  const calls: { url: string; method: string; auth: string; body: unknown }[] = []

  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    const auth = new Headers(init?.headers).get('Authorization') ?? ''
    calls.push({
      url: url.replace('https://api.test', ''),
      method: init?.method ?? 'GET',
      auth,
      body: init?.body,
    })
    if (url.endsWith('/auth-refresh')) {
      return respond({ token: 'fresh', record: { id: 'u1', created: '', updated: '' } })
    }
    return auth === 'Bearer fresh' ? respond({ id: 'r2', created: '', updated: '' }) : respond({}, 401)
  }) as unknown as typeof fetch

  const pb = new LazyPock('https://api.test', { authStore: store })
  const record = await pb.collection('posts').create({ title: 'x' })

  expect(record.id).toBe('r2')
  expect(calls.map((call) => call.url)).toEqual([
    '/api/collections/posts/records',
    '/api/collections/users/auth-refresh',
    '/api/collections/posts/records',
  ])
  expect(calls[2]).toMatchObject({
    method: 'POST',
    auth: 'Bearer fresh',
    body: '{"title":"x"}',
  })
  expect(store.token).toBe('fresh')
  expect(store.collection).toBe('users')
})

test('a rejected sign-in does not refresh the session', async () => {
  const store = new LocalAuthStore()
  store.save('stale', null, 'users')
  let calls = 0
  globalThis.fetch = (async () => {
    calls++
    return respond({}, 401)
  }) as unknown as typeof fetch

  const pb = new LazyPock('https://api.test', { authStore: store })
  await expect(pb.collection('users').authWithPassword('a@b.c', 'wrong')).rejects.toThrow()

  expect(calls).toBe(1)
  expect(store.token).toBe('stale')
})

test('a refresh the server rejects ends the session', async () => {
  const store = new LocalAuthStore()
  store.save('stale', null, 'users')
  globalThis.fetch = (async () => respond({}, 401)) as unknown as typeof fetch

  const pb = new LazyPock('https://api.test', { authStore: store })
  const error = await pb.collection('posts').getOne('r1').catch((e: unknown) => e)

  expect(error).toBeInstanceOf(ClientResponseError)
  expect((error as ClientResponseError).status).toBe(401)
  expect(store.isValid).toBe(false)
})

test('a refresh does not sign out a session another instance already rotated', async () => {
  const store = new LocalAuthStore()
  store.save('stale', null, 'users')
  globalThis.fetch = (async (input: string | URL) => {
    if (String(input).endsWith('/auth-refresh')) {
      // another client sharing this store rotated while our request was in flight
      store.save('other', null, 'users')
    }
    return respond({}, 401)
  }) as unknown as typeof fetch

  const pb = new LazyPock('https://api.test', { authStore: store })
  await pb.collection('posts').getOne('r1').catch(() => {})

  expect(store.token).toBe('other')
})

// ── Schema reads and type generation ─────────────────────

const schema: CollectionSchema[] = [
  {
    id: 'p1',
    name: 'posts',
    type: 'base',
    fields: [
      { name: 'id', type: 'text', required: true, system: true },
      { name: 'created', type: 'autodate', required: true, system: true },
      { name: 'updated', type: 'autodate', required: true, system: true },
      { name: 'title', type: 'text', required: true },
      { name: 'views', type: 'number' },
      { name: 'status', type: 'select', options: { values: ['draft', 'live'] } },
      { name: 'tags', type: 'select', options: { values: ['a', 'b'], maxSelect: 3 } },
      { name: 'cover', type: 'file' },
      { name: 'covers', type: 'file', options: { maxSelect: 5 } },
      { name: 'author', type: 'relation', options: { collectionName: 'users' } },
      { name: 'meta', type: 'json' },
      { name: 'where', type: 'geoPoint' },
      { name: 'secret', type: 'text', hidden: true },
    ],
  },
  {
    id: 'u1',
    name: 'users',
    type: 'auth',
    fields: [
      { name: 'id', type: 'text', required: true, system: true },
      { name: 'created', type: 'autodate', required: true, system: true },
      { name: 'updated', type: 'autodate', required: true, system: true },
      { name: 'email', type: 'email', required: true, system: true },
      { name: 'password_hash', type: 'password', hidden: true, system: true },
      { name: 'verified', type: 'bool', hidden: true, system: true },
      { name: 'emailVisibility', type: 'bool', system: true },
    ],
  },
  {
    id: 'w1',
    name: 'my-weird name',
    type: 'base',
    fields: [
      { name: 'id', type: 'text', required: true, system: true },
      { name: 'created', type: 'autodate', required: true, system: true },
      { name: 'updated', type: 'autodate', required: true, system: true },
    ],
  },
]

test('schema() reads the collections with the api key, not the session', async () => {
  let url = ''
  let header = ''
  const store = new LocalAuthStore()
  store.save('session-token', { id: 'u1', created: '', updated: '' }, 'users')
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    url = String(input)
    header = new Headers(init?.headers).get('Authorization') ?? ''
    // The real endpoint answers with a bare array, not the `{code,message,data}` envelope.
    return new Response(JSON.stringify([{ id: 'p1', name: 'posts', type: 'base' }]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as unknown as typeof fetch

  const pb = new LazyPock('https://api.test', { authStore: store, apiKey: 'lazypock_key' })
  const collections = await pb.schema()

  expect(url).toBe('https://api.test/api/collections')
  expect(header).toBe('Bearer lazypock_key')
  expect(collections).toEqual([{ id: 'p1', name: 'posts', type: 'base' }])
})

test('schema() needs an api key and a 401 there is not a stale session', async () => {
  let calls = 0
  const store = new LocalAuthStore()
  store.save('session-token', { id: 'u1', created: '', updated: '' }, 'users')
  globalThis.fetch = (async () => {
    calls += 1
    return respond({}, 401)
  }) as unknown as typeof fetch

  const pb = new LazyPock('https://api.test', { authStore: store })
  await expect(pb.schema()).rejects.toThrow('LazyPock: schema() needs an apiKey')
  expect(calls).toBe(0)

  const withKey = new LazyPock('https://api.test', { authStore: store, apiKey: 'lazypock_key' })
  await expect(withKey.schema()).rejects.toBeInstanceOf(ClientResponseError)
  // No refresh round-trip: the schema read never carries a session to rotate.
  expect(calls).toBe(1)
})

test('generateTypes emits a record type per collection and a Collections map', () => {
  expect(generateTypes(schema)).toBe(`// Generated by lazypock from GET /api/collections — do not edit.
// Keep this file inside your tsconfig include so the augmentation below applies to
// new LazyPock() too; createClient() is typed from this file alone.
import { LazyPock, RecordCollection, type ClientOptions } from "lazypock"

export type PostsRecord = {
  id: string
  created: string
  updated: string
  title: string
  views: number | null
  status: "draft" | "live" | null
  tags: ("a" | "b")[] | null
  cover: string | null
  covers: string[] | null
  author: string | null
  meta: unknown
  where: { type: "Point"; coordinates: [number, number] } | null
}

export type UsersRecord = {
  id: string
  created: string
  updated: string
  email: string
  emailVisibility: boolean | null
}

export type MyWeirdNameRecord = {
  id: string
  created: string
  updated: string
}

/** Collection name to record type. */
export interface Collections {
  posts: PostsRecord
  users: UsersRecord
  "my-weird name": MyWeirdNameRecord
}

/** Collection name to the columns that can be filtered and sorted. */
export interface QueryFields {
  posts: "id" | "created" | "updated" | "title" | "views" | "status" | "tags" | "cover" | "covers" | "author" | "meta" | "where" | "secret" | "author.id" | "author.created" | "author.updated" | "author.email" | "author.verified" | "author.emailVisibility"
  users: "id" | "created" | "updated" | "email" | "verified" | "emailVisibility"
  "my-weird name": "id" | "created" | "updated"
}

/** Collection name to the relations expand accepts and returns. */
export interface Expands {
  posts: {
    author: UsersRecord
  }
  users: {}
  "my-weird name": {}
}

/** A client typed by this file: names, records, sort/where fields, expansions. */
export type TypedClient = Omit<LazyPock, "collection"> & {
  collection<K extends keyof Collections & string>(
    name: K,
  ): RecordCollection<Collections[K], QueryFields[K], Expands[K]>
}

export function createClient({
  baseUrl = "/",
  ...options
}: { baseUrl?: string } & ClientOptions): TypedClient {
  return new LazyPock(baseUrl, options) as unknown as TypedClient
}

/** Teaches the package about these collections: names are checked and suggested. */
declare module "lazypock" {
  interface CollectionTypes {
    posts: PostsRecord
    users: UsersRecord
    "my-weird name": MyWeirdNameRecord
  }

  interface CollectionQueryFields {
    posts: QueryFields["posts"]
    users: QueryFields["users"]
    "my-weird name": QueryFields["my-weird name"]
  }

  interface CollectionExpandFields {
    posts: Expands["posts"]
    users: Expands["users"]
    "my-weird name": Expands["my-weird name"]
  }
}
`)
})

test('select() asks for those columns only, without touching the cached service', async () => {
  const urls: string[] = []
  globalThis.fetch = (async (input: string | URL) => {
    urls.push(String(input))
    return respond({ page: 1, perPage: 10, totalItems: 0, items: [] })
  }) as unknown as typeof fetch

  const pb = new LazyPock('https://api.test')
  const posts = pb.collection('posts')
  await posts
    .select('id', 'title')
    .getList(1, 10, {
      filter: (w) => w('status').eq('draft').and(w('views').gt(10)),
      sort: ['-created', 'title'],
    })
  await posts.getList(1, 10)

  expect(urls[0]).toBe(
    'https://api.test/api/collections/posts/records?sort=-created%2Ctitle&filter=%28status+%3D+%27draft%27%29+%26%26+%28views+%3E+10%29&fields=id%2Ctitle&page=1&perPage=10',
  )
  expect(urls[1]).toBe('https://api.test/api/collections/posts/records?page=1&perPage=10')
})

test('expand is joined into a comma-separated query param, on lists and singles', async () => {
  const urls: string[] = []
  globalThis.fetch = (async (input: string | URL) => {
    urls.push(String(input))
    return respond({ page: 1, perPage: 1, totalItems: 1, items: [{ id: 'r1' }] })
  }) as unknown as typeof fetch

  const posts = new LazyPock('https://api.test').collection('posts')
  await posts.getList(1, 1, { expand: ['author', 'tags'] })
  await posts.getOne('r1', { expand: ['author'] })
  await posts.getOne('r1', { expand: ['author.email'] })

  expect(urls[0]).toBe(
    'https://api.test/api/collections/posts/records?expand=author%2Ctags&page=1&perPage=1',
  )
  expect(urls[1]).toBe('https://api.test/api/collections/posts/records/r1?expand=author')
  expect(urls[2]).toBe('https://api.test/api/collections/posts/records/r1?expand=author.email')
})

test('filter values are quoted and escaped, and getFirstListItem takes a Filter', async () => {
  let url = ''
  globalThis.fetch = (async (input: string | URL) => {
    url = String(input)
    return respond({ page: 1, perPage: 1, totalItems: 1, items: [{ id: 'r1' }] })
  }) as unknown as typeof fetch

  const pb = new LazyPock('https://api.test')
  expect(field('title').eq("it's").or(field('views').eq(null)).expression).toBe(
    "(title = 'it\\'s') || (views = null)",
  )

  const record = await pb.collection('posts').getFirstListItem(field('title').eq('hi'))
  expect(record.id).toBe('r1')
  expect(url).toBe("https://api.test/api/collections/posts/records?filter=title+%3D+%27hi%27&page=1&perPage=1")
})
