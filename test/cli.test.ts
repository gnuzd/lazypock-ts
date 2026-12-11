import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const schema = [
  {
    id: 'p1',
    name: 'posts',
    type: 'base',
    fields: [
      { name: 'id', type: 'text', required: true, system: true },
      { name: 'created', type: 'autodate', required: true, system: true },
      { name: 'updated', type: 'autodate', required: true, system: true },
      { name: 'title', type: 'text', required: true },
    ],
  },
]

// Async on purpose: a synchronous spawn would block the in-process mock server.
async function run(...args: string[]) {
  const cli = Bun.spawn(['bun', 'src/cli.ts', ...args], { stderr: 'pipe', stdout: 'pipe' })
  const [stderr, exitCode] = await Promise.all([new Response(cli.stderr).text(), cli.exited])
  return { stderr, exitCode }
}

test('the cli writes a typed module from the server schema', async () => {
  let path = ''
  let auth = ''
  const server = Bun.serve({
    port: 0,
    fetch: (request) => {
      path = new URL(request.url).pathname
      auth = request.headers.get('authorization') ?? ''
      return Response.json(schema)
    },
  })

  const out = join(mkdtempSync(join(tmpdir(), 'lazypock-cli-')), 'types.ts')
  // A trailing /api, as the docs show, must still work.
  const cli = await run('--url', `http://localhost:${server.port}/api`, '--apikey', 'lazypock_test', '--out', out)
  server.stop(true)

  expect(cli.stderr).toBe('')
  expect(cli.exitCode).toBe(0)
  expect(path).toBe('/api/collections')
  expect(auth).toBe('Bearer lazypock_test')
  expect(readFileSync(out, 'utf8')).toContain(`export type PostsRecord = {
  id: string
  created: string
  updated: string
  title: string
}
`)
  expect(readFileSync(out, 'utf8')).toContain('declare module "lazypock"')
})

test('--package points the generated file at the installed name', async () => {
  const server = Bun.serve({ port: 0, fetch: () => Response.json(schema) })
  const out = join(mkdtempSync(join(tmpdir(), 'lazypock-cli-')), 'types.ts')
  const cli = await run('--url', `http://localhost:${server.port}`, '--apikey', 'k', '--out', out, '--package', 'lazypock-ts')
  server.stop(true)

  const written = readFileSync(out, 'utf8')
  expect(cli.exitCode).toBe(0)
  expect(written).toContain('from "lazypock-ts"')
  expect(written).toContain('declare module "lazypock-ts"')
})

test('the cli reports a rejected key and exits non-zero', async () => {
  const server = Bun.serve({
    port: 0,
    fetch: () =>
      Response.json(
        { code: 401, message: 'the API key is invalid or revoked', data: {} },
        { status: 401 },
      ),
  })
  const cli = await run('--url', `http://localhost:${server.port}`, '--apikey', 'lazypock_nope')
  server.stop(true)

  expect(cli.exitCode).toBe(1)
  expect(cli.stderr).toContain('the API key is invalid or revoked')
})

test('the cli explains itself when the key is missing', async () => {
  const cli = await run('--url', 'http://localhost:1')
  expect(cli.exitCode).toBe(1)
  expect(cli.stderr).toContain('usage: lazypock')
})
