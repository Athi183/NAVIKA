// Copies the Ramanujan floor data from the viewer (its single source of truth)
// into this app's public/data. Runs automatically before `npm run dev` and
// `npm run build`; the copies are git-ignored.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = join(here, '../../ramanujan-viewer/public/data')
const target = join(here, '../public/data')
const viewerRoot = join(here, '../../ramanujan-viewer')
const viewerBuild = join(viewerRoot, 'dist')
const embeddedViewer = join(here, '../public/ramanujan-viewer')

if (!existsSync(source)) {
  console.warn(`sync-ramanujan-data: ${source} not found, keeping existing copies`)
  process.exit(0)
}

const entries = readdirSync(source).filter((name) => name.startsWith('Ramanujan_F') || name === 'floor_slab_footprints.json')
mkdirSync(target, { recursive: true })
for (const name of entries) {
  cpSync(join(source, name), join(target, name), { recursive: true })
}
console.log(`sync-ramanujan-data: copied ${entries.join(', ')}`)

const reviewSource = join(here, '../../public/review/walkable-connections.html')
const reviewTarget = join(here, '../public/review')
if (existsSync(reviewSource)) {
  mkdirSync(reviewTarget, { recursive: true })
  cpSync(reviewSource, join(reviewTarget, 'walkable-connections.html'))
  console.log('sync-ramanujan-data: copied the walkable connection review page')
}

// Embed the standalone viewer build unchanged so the kiosk preview uses the
// same full semantic model as ramanujan-viewer, rather than a second renderer.
// On Windows npm is exposed as a .cmd shim, which spawnSync cannot execute
// directly. Prefer the npm CLI path supplied by npm scripts; fall back to
// the platform command when this file is run directly with Node.
const npmCli = process.env.npm_execpath
if (npmCli && existsSync(npmCli)) {
  execFileSync(process.execPath, [npmCli, 'run', 'build'], { cwd: viewerRoot, stdio: 'inherit' })
} else if (process.platform === 'win32') {
  execFileSync('npm.cmd', ['run', 'build'], {
    cwd: viewerRoot,
    stdio: 'inherit',
    shell: true,
  })
} else {
  execFileSync('npm', ['run', 'build'], { cwd: viewerRoot, stdio: 'inherit' })
}
if (!existsSync(join(viewerBuild, 'index.html'))) {
  throw new Error(`Ramanujan viewer build did not produce ${viewerBuild}/index.html`)
}
rmSync(embeddedViewer, { recursive: true, force: true })
cpSync(viewerBuild, embeddedViewer, { recursive: true })
console.log('sync-ramanujan-data: embedded the standalone Ramanujan viewer')
