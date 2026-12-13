import { Container } from '@cloudflare/containers'

const API_CONTAINER_ID = 'navika-api-singleton'

export class NavikaApiContainer extends Container {
  defaultPort = 8000
  sleepAfter = '10m'

  async fetch(request) {
    await this.startAndWaitForPorts({
      ports: 8000,
      startOptions: {
        enableInternet: true,
        envVars: {
          PORT: '8000',
          GROQ_API_KEY: this.env.GROQ_API_KEY || '',
          NAVIKA_STAFF_KEY: this.env.NAVIKA_STAFF_KEY || '',
        },
      },
      cancellationOptions: {
        portReadyTimeoutMS: 180_000,
      },
    })

    return this.containerFetch(request, 8000)
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)

    if (url.pathname.startsWith('/api/')) {
      const backend = env.NAVIKA_API.getByName(API_CONTAINER_ID)
      try {
        return await backend.fetch(request)
      } catch (error) {
        console.error('NAVIKA API container request failed', error)
        return Response.json(
          { error: 'NAVIKA backend is starting or temporarily unavailable.' },
          { status: 503, headers: { 'Retry-After': '10' } },
        )
      }
    }

    return env.ASSETS.fetch(request)
  },
}
