import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { readLocalProductSpec } from '../src/workspace/local.js'

const productWith = (files: Record<string, string>) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linea-spec-'))
  fs.mkdirSync(path.join(dir, '.linea'))
  for (const [name, version] of Object.entries(files)) fs.writeFileSync(path.join(dir, '.linea', name), JSON.stringify({ spec: { basicData: { name: 'shop', version } } }))
  return dir
}

test('a product never generated is read from its draft; a generated one from spec.json', () => {
  expect(readLocalProductSpec(productWith({ 'spec.draft.json': '0.0.0' })).basicData?.version).toBe('0.0.0')
  expect(readLocalProductSpec(productWith({ 'spec.draft.json': '0.0.2', 'spec.json': '0.0.1' })).basicData?.version).toBe('0.0.1')
  expect(() => readLocalProductSpec(productWith({}))).toThrow(/No spec found/)
})
