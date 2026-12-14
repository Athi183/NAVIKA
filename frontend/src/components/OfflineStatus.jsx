import { useEffect, useState } from 'react'

const initialCache = { required: 0, cached: 0, failedFiles: [] }

export default function OfflineStatus() {
  const [online, setOnline] = useState(() => navigator.onLine)
  const [cache, setCache] = useState(initialCache)
  const [controlled, setControlled] = useState(() => Boolean(navigator.serviceWorker?.controller))
  const [retrying, setRetrying] = useState(false)

  useEffect(() => {
    const updateOnline = () => setOnline(navigator.onLine)
    const updateController = () => setControlled(Boolean(navigator.serviceWorker?.controller))
    const receiveMessage = (event) => {
      if (event.data?.type === 'NAVIKA_OFFLINE_STATUS') {
        setCache(event.data.status)
        setRetrying(false)
      }
    }
    window.addEventListener('online', updateOnline)
    window.addEventListener('offline', updateOnline)
    navigator.serviceWorker?.addEventListener('controllerchange', updateController)
    navigator.serviceWorker?.addEventListener('message', receiveMessage)

    navigator.serviceWorker?.ready.then((registration) => {
      const worker = navigator.serviceWorker.controller || registration.active
      worker?.postMessage({ type: 'NAVIKA_OFFLINE_STATUS' })
      updateController()
    }).catch(() => {})

    return () => {
      window.removeEventListener('online', updateOnline)
      window.removeEventListener('offline', updateOnline)
      navigator.serviceWorker?.removeEventListener('controllerchange', updateController)
      navigator.serviceWorker?.removeEventListener('message', receiveMessage)
    }
  }, [])

  // The production service worker is intentionally disabled by Vite's dev server.
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return null

  const complete = controlled && cache.required > 0 && cache.cached === cache.required
  if (online && complete) return null

  const label = !online
    ? complete ? 'Offline · navigation and 3D maps are cached on this device.' : 'Offline · some NAVIKA files may not be cached on this device.'
    : !controlled ? 'Preparing offline maps. Keep NAVIKA open until setup finishes.'
      : cache.required === 0 ? 'Checking offline map cache…'
      : cache.failedFiles?.length ? `Offline maps partially cached (${cache.cached}/${cache.required}).`
        : 'Offline maps are ready on this device.'

  return <div role="status" className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-sm font-semibold text-amber-950">
    {label} Chat answers need a reachable NAVIKA backend; cloud chat also needs internet.
    {online && cache.failedFiles?.length > 0 && <button type="button" disabled={retrying} onClick={() => {
      setRetrying(true)
      navigator.serviceWorker?.controller?.postMessage({ type: 'NAVIKA_RETRY_OFFLINE_CACHE' })
    }} className="ml-2 underline underline-offset-2 disabled:opacity-60">{retrying ? 'Retrying…' : 'Retry offline setup'}</button>}
  </div>
}
