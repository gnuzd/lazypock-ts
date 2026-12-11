#!/usr/bin/env node
// Fetch the live schema and write a typed module:
//   npx lazypock --url http://localhost:4000 --apikey lazypock_…
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { LazyPock } from './client'
import { generateTypes } from './typegen'

const USAGE = `usage: lazypock --url <base url> --apikey <key> [--out <file>]

  --url      base url of the server; a trailing /api is optional
  --apikey   API key from the Studio
  --out      file to write, default lazypock.types.ts
  --package  module name the generated file imports from, default lazypock
  --help     this text

Every flag also reads an environment variable:
  LAZYPOCK_URL, LAZYPOCK_API_KEY, LAZYPOCK_OUT, LAZYPOCK_PACKAGE`

const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) {
  console.log(USAGE)
  process.exit(0)
}

const option = (...names: string[]): string => {
  for (const name of names) {
    const at = args.indexOf(`--${name}`)
    if (at !== -1 && args[at + 1]) return args[at + 1]!
  }
  return ''
}

const url = option('url') || process.env.LAZYPOCK_URL || ''
const apiKey = option('apikey', 'api-key') || process.env.LAZYPOCK_API_KEY || ''
const packageName = option('package') || process.env.LAZYPOCK_PACKAGE || 'lazypock'
const out = resolve(option('out', 'output') || process.env.LAZYPOCK_OUT || 'lazypock.types.ts')

if (!url || !apiKey) {
  console.error(USAGE)
  process.exit(1)
}

// The client's base url has no `/api`, so a PocketBase-style one is accepted too.
const base = url.replace(/\/api\/?$/, '').replace(/\/+$/, '')

try {
  const collections = await new LazyPock(base, { apiKey }).schema()
  writeFileSync(out, generateTypes(collections, { packageName }))
  console.log(`wrote ${out} from ${collections.length} collection(s)`)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
