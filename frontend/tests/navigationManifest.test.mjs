import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const frontendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = path.join(frontendDir, 'public', 'data')

test('navigation manifest fingerprints the current graph files and marks review status', async () => {
  const manifest = JSON.parse(await readFile(path.join(dataDir, 'navigation_manifest.json'), 'utf8'))
  assert.match(manifest.graph_version, /^nav-[a-f0-9]{16}$/)
  assert.equal(manifest.validation.passed, true)
  assert.equal(manifest.validation.unreachable_destination_count, 0)
  assert.equal(manifest.review_status, 'auto_generated_requires_review')
  assert.ok(manifest.files.length >= 10)

  for (const file of manifest.files) {
    const bytes = await readFile(path.join(dataDir, file.path))
    const digest = createHash('sha256').update(bytes).digest('hex')
    assert.equal(digest, file.sha256, `${file.path} should match the manifest hash`)
    assert.equal(bytes.byteLength, file.bytes, `${file.path} should match the manifest byte length`)
  }
})
