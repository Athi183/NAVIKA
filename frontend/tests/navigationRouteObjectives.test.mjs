import test from 'node:test'
import assert from 'node:assert/strict'
import { phoneRouteUrl, prepareBuilding, readPhoneLink, routeFrom } from '../src/services/mgeorgeRoute.js'

function makeModel() {
  const building = {
    building: 'Test Block',
    kiosk_floor: 0,
    floors: [],
    shafts: [
      { id: 'stairs', name: 'Stairs', kind: 'stairs', routable: true },
      { id: 'lift', name: 'Lift', kind: 'lift', routable: true },
    ],
    vertical_nodes: [
      { id: 'lift-car-0', floor: 0, shaft: 'lift', x: 4, y: 0 },
      { id: 'lift-car-3', floor: 3, shaft: 'lift', x: 4, y: 0 },
    ],
    vertical_edges: [
      { from: 'stairs-0', to: 'stairs-3', weight_m: 54, kind: 'stairs', shaft: 'stairs' },
      { from: 'lift-0', to: 'lift-car-0', weight_m: 18, kind: 'lift_board', shaft: 'lift' },
      { from: 'lift-car-0', to: 'lift-car-3', weight_m: 40, kind: 'lift', shaft: 'lift' },
      { from: 'lift-car-3', to: 'lift-3', weight_m: 18, kind: 'lift_board', shaft: 'lift' },
    ],
    links: [],
  }
  const floor0 = {
    floor_number: 0,
    name: 'Ground Floor',
    graph: {
      nodes: [
        { id: 'start', floor: 0, x: 0, y: 0 },
        { id: 'stairs-0', floor: 0, x: 2, y: 0 },
        { id: 'lift-0', floor: 0, x: 4, y: 0 },
      ],
      edges: [
        { from: 'start', to: 'stairs-0', weight_m: 2 },
        { from: 'start', to: 'lift-0', weight_m: 4 },
      ],
      destinations: [],
    },
  }
  const floor3 = {
    floor_number: 3,
    name: 'Third Floor',
    graph: {
      nodes: [
        { id: 'stairs-3', floor: 3, x: 2, y: 0 },
        { id: 'lift-3', floor: 3, x: 4, y: 0 },
        { id: 'destination-node', floor: 3, x: 6, y: 0 },
      ],
      edges: [
        { from: 'stairs-3', to: 'destination-node', weight_m: 4 },
        { from: 'lift-3', to: 'destination-node', weight_m: 2 },
      ],
      destinations: [],
    },
  }
  return prepareBuilding(building, [floor0, floor3])
}

test('shortest and fastest use separate Dijkstra cost units', () => {
  const model = makeModel()
  const start = { node: 'start', xy: [0, 0], approach_xy: [0, 0], opening: 'Start' }
  const destination = { id: 'test-destination', name: 'Destination', node: 'destination-node', floor: 3, xy: [6, 0], approach_xy: [6, 0], anchor_walkable: true, line_of_sight: true }

  const shortest = routeFrom(model, start, destination, { objective: 'shortest' })
  const fastest = routeFrom(model, start, destination, { objective: 'fastest' })

  assert.equal(shortest.objective, 'shortest')
  assert.equal(fastest.objective, 'fastest')
  assert.equal(shortest.transitions[0].kind, 'stairs')
  assert.equal(fastest.transitions[0].kind, 'lift')
  assert.ok(Math.abs(fastest.objectiveCost - fastest.durationS) < 1e-9)
  assert.ok(shortest.objectiveCost > fastest.objectiveCost)
})

test('step-free fastest routing still excludes stairs', () => {
  const model = makeModel()
  const start = { node: 'start', xy: [0, 0], approach_xy: [0, 0], opening: 'Start' }
  const destination = { id: 'test-destination', name: 'Destination', node: 'destination-node', floor: 3, xy: [6, 0], approach_xy: [6, 0], anchor_walkable: true, line_of_sight: true }
  const route = routeFrom(model, start, destination, { stepFree: true, objective: 'fastest' })

  assert.ok(route)
  assert.equal(route.objective, 'fastest')
  assert.ok(route.transitions.every((transition) => transition.kind === 'lift'))
})

test('QR route links retain objective and graph version', () => {
  globalThis.window = { location: { origin: 'https://navika.example' } }
  const url = new URL(phoneRouteUrl({ id: 'library' }, {
    objective: 'fastest',
    graphVersion: 'nav-0123456789abcdef',
    now: 1_800_000_000_000,
  }))
  const link = readPhoneLink(url.search)

  assert.equal(link.objective, 'fastest')
  assert.equal(link.graphVersion, 'nav-0123456789abcdef')
  assert.equal(link.to, 'library')
  delete globalThis.window
})
