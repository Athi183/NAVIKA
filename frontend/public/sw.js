const CACHE_PREFIX = 'navika-offline-'
const CACHE_NAME = `${CACHE_PREFIX}v2`
const STATUS_URL = '/__navika_offline_status__'
const FLOOR_KEYS = ['00', '01', '02', '03', '04']
const MGEORGE_FLOORS = ['MGEORGE_00', 'MGEORGE_01', 'MGEORGE_02', 'MGEORGE_03', 'MGEORGE_04']
const RAMANUJAN_FLOORS = ['R0', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6']
const DETAILED_RAMANUJAN_FLOORS = ['FG', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6']

const NAV_DATA = [
  '/data/MGeorge_nav/building.json',
  '/data/navigation_manifest.json',
  '/data/MGeorge_nav/site_graph.json',
  ...FLOOR_KEYS.flatMap((floor) => [
    `/data/MGeorge_nav/floor_${floor}_walkable_graph.json`,
    `/data/MGeorge_nav/floor_${floor}_rooms.json`,
    `/data/MGeorge_nav/floor_${floor}_walls.json`,
  ]),
  '/data/Ramanujan_nav/building.json',
  ...RAMANUJAN_FLOORS.flatMap((floor) => [
    `/data/Ramanujan_nav/floor_${floor}_walkable_graph.json`,
    `/data/Ramanujan_nav/floor_${floor}_rooms.json`,
    `/data/Ramanujan_nav/floor_${floor}_walls.json`,
    `/data/Ramanujan_nav/floor_${floor}_rooms.png`,
  ]),
  ...DETAILED_RAMANUJAN_FLOORS.flatMap((floor) => [
    `/data/Ramanujan_${floor}/walls.json`,
    `/data/Ramanujan_${floor}/semantics.json`,
    `/data/Ramanujan_${floor}/floor_regions.json`,
  ]),
  '/data/Ramanujan_nav/floor_R5_ifc.glb',
  '/data/Ramanujan_nav/floor_R5_ifc.json',
  '/data/MGeorge_DXF/manifest.json',
  '/data/MGeorge_DXF/college_plans.json',
  ...MGEORGE_FLOORS.flatMap((floor) => [
    `/data/MGeorge_DXF/${floor}/walls.json`,
    `/data/MGeorge_DXF/${floor}/semantics.json`,
    `/data/MGeorge_DXF/${floor}/floor_regions.json`,
  ]),
  '/data/campus_osm.json',
  '/data/campus_massing.json',
  '/data/campus_terrain.json',
  '/data/floor_slab_footprints.json',
  '/data/closures.json',
]

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME)
    const indexResponse = await fetch('/index.html')
    if (!indexResponse.ok) throw new Error('NAVIKA app shell could not be fetched for offline setup.')
    const indexText = await indexResponse.clone().text()
    const appBundles = [...indexText.matchAll(/(?:src|href)="([^"]*\/assets\/[^\"]+)"/g)].map((match) => match[1])
    await cache.put('/index.html', indexResponse)
    const requiredFiles = [...new Set(['/', '/manifest.webmanifest', ...appBundles, ...NAV_DATA])]
    const results = await Promise.allSettled(requiredFiles.map(async (path) => {
      const response = await fetch(path, { cache: 'reload' })
      if (!response.ok) throw new Error(`${path} returned ${response.status}`)
      await cache.put(path, response)
    }))
    const failedFiles = results.flatMap((result, index) => result.status === 'rejected' ? [requiredFiles[index]] : [])
    await cache.put(STATUS_URL, new Response(JSON.stringify({
      version: CACHE_NAME,
      checkedAt: new Date().toISOString(),
      required: requiredFiles.length + 1,
      cached: results.filter((result) => result.status === 'fulfilled').length + 1,
      failedFiles,
    }), { headers: { 'Content-Type': 'application/json' } }))
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME).map((name) => caches.delete(name)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  // Chat, closures, health and speech APIs must stay live; never serve stale API data.
  if (url.pathname.startsWith('/api/')) return

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request)
        if (response.ok) (await caches.open(CACHE_NAME)).put('/index.html', response.clone())
        return response
      } catch {
        return (await caches.match('/index.html')) || Response.error()
      }
    })())
    return
  }

  const isAppAsset = url.pathname.startsWith('/assets/')
    || url.pathname.startsWith('/data/')
    || url.pathname.startsWith('/fonts/')
    || url.pathname.startsWith('/images/')
    || url.pathname === '/manifest.webmanifest'
  if (!isAppAsset) return

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME)
    const isNavigationGraph = url.pathname === '/data/navigation_manifest.json'
      || /\/(?:building|site_graph)\.json$/.test(url.pathname)
      || /\/floor_[^/]+_walkable_graph\.json$/.test(url.pathname)
    if (isNavigationGraph) {
      try {
        const response = await fetch(request)
        if (response.ok) {
          await cache.put(request, response.clone())
          return response
        }
      } catch {
        // Use the last installed navigation snapshot when the device is offline.
      }
      return (await cache.match(request)) || Response.error()
    }

    const cached = await cache.match(request)
    if (cached) {
      event.waitUntil(fetch(request).then((response) => {
        if (response.ok) return cache.put(request, response)
        return undefined
      }).catch(() => undefined))
      return cached
    }
    try {
      const response = await fetch(request)
      if (response.ok) await cache.put(request, response.clone())
      return response
    } catch {
      return Response.error()
    }
  })())
})

self.addEventListener('message', (event) => {
  if (!['NAVIKA_OFFLINE_STATUS', 'NAVIKA_RETRY_OFFLINE_CACHE'].includes(event.data?.type)) return
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME)
    const response = await cache.match(STATUS_URL)
    let status = response ? await response.json() : {
      version: CACHE_NAME,
      checkedAt: null,
      required: NAV_DATA.length,
      cached: 0,
      failedFiles: NAV_DATA,
    }
    if (event.data.type === 'NAVIKA_RETRY_OFFLINE_CACHE' && self.navigator.onLine && status.failedFiles.length) {
      const previousFailedFiles = status.failedFiles
      const results = await Promise.allSettled(previousFailedFiles.map(async (path) => {
        const resource = await fetch(path, { cache: 'reload' })
        if (!resource.ok) throw new Error(`${path} returned ${resource.status}`)
        await cache.put(path, resource)
      }))
      const stillFailed = results.flatMap((result, index) => result.status === 'rejected' ? [previousFailedFiles[index]] : [])
      status = {
        ...status,
        checkedAt: new Date().toISOString(),
        cached: status.cached + results.filter((result) => result.status === 'fulfilled').length,
        failedFiles: stillFailed,
      }
      await cache.put(STATUS_URL, new Response(JSON.stringify(status), { headers: { 'Content-Type': 'application/json' } }))
    }
    event.source?.postMessage({ type: 'NAVIKA_OFFLINE_STATUS', status })
  })())
})
