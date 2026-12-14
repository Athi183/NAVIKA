// Walkable-graph routing for the whole M. George Block.
// Data comes from scripts/build_mgeorge_nav_graph.py: one corridor centreline
// graph per floor (all in floor 1's frame, metres) plus building.json, which
// joins the floors through stair and lift shafts. The kiosk is the fixed source.
// Ramanujan Block floors (scripts/build_ramanujan_nav_graph.py) join over the
// Second Floor bridge; their floors are keyed 'R0' through 'R6'.

const DATA_BASE = '/data/MGeorge_nav'
const RAMANUJAN_BASE = '/data/Ramanujan_nav'
const WALK_SPEED_MPS = 1.2
// Assumed vertical travel times; keep in step with building.json "assumptions".
const STAIR_SECONDS_PER_FLOOR = 15
const LIFT_WAIT_SECONDS = 30
const LIFT_SECONDS_PER_FLOOR = 3
const ORDINAL = ['Ground', 'First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth']

export const CATEGORY_LABELS = {
  lab: 'Labs',
  classroom: 'Classrooms',
  hall: 'Halls',
  department: 'Departments',
  office: 'Offices',
  library: 'Library',
  toilet: 'Toilets',
  stairs: 'Stairs',
  lift: 'Lifts',
  exit: 'Exits',
  entrance: 'Entrance',
  circulation: 'Lobby',
  service: 'Service rooms',
  facility: 'Facilities',
  food: 'Food & dining',
  building: 'Other buildings',
  sports: 'Sports',
  parking: 'Parking',
  gate: 'Gates',
}

const LANDMARK_CATEGORIES = new Set(['stairs', 'lift', 'toilet', 'entrance', 'library'])

/** "Second Floor" for floor 2; "Fifth Floor (Ramanujan)" for 'R5'; "Outside" for the campus paths. */
export function floorName(floor) {
  if (floor === SITE) return 'Outside'
  if (isRamanujan(floor)) return `${storeyName(floor)} (Ramanujan)`
  return storeyName(floor)
}

/** "Fifth Floor" for floor 5 or 'R5', without the building. */
export function storeyName(floor) {
  const level = levelOf(floor)
  return `${ORDINAL[level] ?? `Level ${level}`} Floor`
}

const isRamanujan = (floor) => typeof floor === 'string' && floor.startsWith('R')

/** Storey number of a floor key (2 for 2 and 'R2'); null outside. */
export function levelOf(floor) {
  if (floor === SITE) return null
  return isRamanujan(floor) ? Number(floor.slice(1)) : floor
}

/** True when a stair/lift transition goes up. */
export const goesUp = (transition) => levelOf(transition.toFloor) > levelOf(transition.fromFloor)

/** The campus paths are routed like one more "floor" with this key. */
export const SITE = 'site'

async function fetchJson(file, base = DATA_BASE) {
  const response = await fetch(`${base}/${file}`)
  if (!response.ok) throw new Error(`Could not load ${file}.`)
  return response.json()
}

async function loadFloors(building, base) {
  return Promise.all(building.floors.map(async (spec) => {
    const [graph, walls, rooms] = await Promise.all([
      fetchJson(spec.graph, base),
      fetchJson(spec.walls, base),
      // Room colours for the 3D model; routing works without them.
      fetchJson(spec.rooms, base).catch(() => null),
    ])
    return { ...spec, name: floorName(spec.floor_number), graph, walls, rooms, base }
  }))
}

export async function loadBuilding() {
  const [building, navigationManifest] = await Promise.all([
    fetchJson('building.json'),
    fetchJson('navigation_manifest.json', '/data').catch(() => null),
  ])
  const floors = await loadFloors(building, DATA_BASE)
  // Outdoor campus paths (scripts/build_campus_nav_graph.py); optional.
  const site = await fetchJson('site_graph.json').catch(() => null)
  const ramanujanDisplay = await fetchJson('display_floors.json', RAMANUJAN_BASE).catch(() => null)
  // Ramanujan Block over the bridge; optional.
  const ramanujan = await fetchJson('building.json', RAMANUJAN_BASE)
    .then(async (annex) => ({
      building: annex,
      floors: await loadFloors(annex, RAMANUJAN_BASE),
      displayFloors: annex.display_floors?.length
        ? await loadFloors({ floors: annex.display_floors }, RAMANUJAN_BASE)
        : [],
    }))
    .catch(() => null)
  // Storey outlines for the 3D campus view (scripts/build_campus_massing.py); optional.
  const massing = await fetchJson('campus_massing.json', '/data').catch(() => null)
  // OpenStreetMap layer and GPS conversion (scripts/build_campus_osm.py); optional.
  const osm = await fetchJson('campus_osm.json', '/data').catch(() => null)
  // Ground heights (scripts/build_campus_terrain.py), once enough spots are measured;
  // `?terrain=preview` shows them before that.
  const terrainFile = await fetchJson('campus_terrain.json', '/data').catch(() => null)
  const terrain = terrainFile && (terrainFile.ready || new URLSearchParams(window.location.search).get('terrain') === 'preview') ? terrainFile : null
  const prepared = prepareBuilding(building, floors, site, ramanujan ? [ramanujan] : [])
  const displayFloors = new Map(
    [...(prepared.displayFloors ?? []), ...(ramanujanDisplay?.floors ?? [])]
      .map((floor) => [floor.floor_number, floor]),
  )
  return {
    ...prepared,
    displayFloors: [...displayFloors.values()],
    massing, osm, terrain, navigationManifest, graphVersion: navigationManifest?.graph_version ?? null,
  }
}

/** Ground height in metres above the main entrance at a map point outside; 0 without terrain. */
export function terrainHeight(terrain, [x, y]) {
  if (!terrain) return 0
  const { origin_xy: [x0, y0], cell_m: cell, cols, rows, heights_cm: heights } = terrain
  const c = Math.min(cols - 1, Math.max(0, (x - x0) / cell))
  const r = Math.min(rows - 1, Math.max(0, (y - y0) / cell))
  const [c0, r0] = [Math.floor(c), Math.floor(r)]
  const [c1, r1] = [Math.min(c0 + 1, cols - 1), Math.min(r0 + 1, rows - 1)]
  const at = (row, col) => heights[row * cols + col] / 100
  const [fc, fr] = [c - c0, r - r0]
  return (at(r0, c0) * (1 - fc) + at(r0, c1) * fc) * (1 - fr) + (at(r1, c0) * (1 - fc) + at(r1, c1) * fc) * fr
}

/** A GPS position (degrees) in map metres, using the OpenStreetMap fit; null without it. */
export function latLonToMap(osm, lat, lon) {
  if (!osm?.geo) return null
  const { lat0, lon0, matrix: [[a, b], [c, d]], shift: [sx, sy] } = osm.geo
  const east = (lon - lon0) * 111320 * Math.cos((lat0 * Math.PI) / 180)
  const north = (lat - lat0) * 110574
  return [a * east + b * north + sx, c * east + d * north + sy]
}

/**
 * Combine the floors (and, when given, the outdoor campus paths and other
 * buildings joined by links such as the bridge) into one routable model.
 * `floors`, `site` and `annexes` ({ building, floors }) as loaded by loadBuilding().
 */
export function prepareBuilding(building, floors, site = null, annexes = []) {
  const allFloors = [...floors, ...annexes.flatMap((annex) => annex.floors)]
  const prepared = allFloors.map((floor) => ({ ...floor, name: floor.name ?? floorName(floor.floor_number), mask: decodeMask(floor.graph.walkable_mask) }))
  const buildings = [building, ...annexes.map((annex) => annex.building)]
  const byFloor = new Map(prepared.map((floor) => [floor.floor_number, floor]))
  const outside = site && {
    floor_number: SITE, name: floorName(SITE), graph: site, walls: null, rooms: null,
    mask: decodeMask(site.walkable_mask), level_floor: site.level_floor,
  }
  if (outside) byFloor.set(SITE, outside)
  const nodes = new Map()
  for (const floor of outside ? [...prepared, outside] : prepared) {
    for (const node of floor.graph.nodes) nodes.set(node.id, { floor: floor.floor_number, xy: [node.x, node.y] })
  }
  // Doors between the building and the campus paths (the main entrance).
  const linkEdge = new Map()
  // ...and walkways between buildings (the Ramanujan bridge), as { kind, name, from, to, weight }.
  const links = [
    ...(site?.links ?? []).map((link) => ({ kind: 'entrance', name: link.name, from: link.indoor_node, to: link.site_node, weight: link.weight_m })),
    ...buildings.flatMap((item) => item.links ?? []).map((link) => ({ ...link, from: link.from_node, to: link.to_node, weight: link.weight_m })),
  ]
  for (const link of links) {
    linkEdge.set(`${link.from}|${link.to}`, link)
    linkEdge.set(`${link.to}|${link.from}`, link)
  }
  const verticalNodes = buildings.flatMap((item) => item.vertical_nodes)
  const verticalEdges = buildings.flatMap((item) => item.vertical_edges)
  for (const node of verticalNodes) nodes.set(node.id, { floor: node.floor, xy: [node.x, node.y], shaft: node.shaft })
  const shafts = new Map(buildings.flatMap((item) => item.shafts).map((shaft) => [shaft.id, shaft]))
  const verticalEdge = new Map()
  for (const edge of verticalEdges) {
    verticalEdge.set(`${edge.from}|${edge.to}`, edge)
    verticalEdge.set(`${edge.to}|${edge.from}`, edge)
  }

  const link = (adjacency, from, to, weight) => {
    adjacency.get(from).push({ to, weight })
    adjacency.get(to).push({ to: from, weight })
  }
  // mode: 'any' (stairs or lifts in use), 'stepFree' (lifts only) or 'evacuate'
  // (stairs only, fire escapes included, never a lift). `blocked` (see
  // applyClosures) leaves out closed corridors, stairs, lifts and walkways.
  const makeAdjacency = (mode = 'any', blocked = null, objective = 'shortest') => {
    const graphCost = (weightM, kind = 'walk', from = null, to = null, measuredDistanceM = weightM) => {
      if (objective !== 'fastest') return weightM
      if (kind === 'stairs' || kind === 'fire_stairs') return STAIR_SECONDS_PER_FLOOR * Math.max(1, Math.abs(levelOf(to) - levelOf(from)))
      if (kind === 'lift_board') return LIFT_WAIT_SECONDS / 2
      if (kind === 'lift') return LIFT_SECONDS_PER_FLOOR * Math.max(1, Math.abs(levelOf(to) - levelOf(from)))
      return measuredDistanceM / WALK_SPEED_MPS
    }
    const adjacency = new Map([...nodes.keys()].map((id) => [id, []]))
    for (const floor of outside ? [...prepared, outside] : prepared) {
      for (const edge of floor.graph.edges) {
        if (!blocked?.edge(floor.floor_number, edge.from, edge.to)) link(adjacency, edge.from, edge.to, graphCost(edge.weight_m))
      }
    }
    for (const item of links) if (!blocked?.link(item)) link(adjacency, item.from, item.to, graphCost(item.weight, item.kind, null, null, item.length_m ?? item.weight))
    for (const edge of verticalEdges) {
      const shaft = shafts.get(edge.shaft)
      if (!shaft || blocked?.shaft(edge.shaft)) continue
      const usable = mode === 'evacuate'
        ? shaft.kind !== 'lift'
        // Fire escape stairs are not for everyday routes; stairs are skipped for step-free routes.
        : shaft.routable && (mode !== 'stepFree' || shaft.kind === 'lift')
      if (usable) link(adjacency, edge.from, edge.to, graphCost(edge.weight_m, edge.kind, nodes.get(edge.from)?.floor, nodes.get(edge.to)?.floor))
    }
    return adjacency
  }

  // Not offered: stairs/lifts not in normal use, and places the stairs/lifts
  // in use cannot reach (both flagged by the build script).
  const destinations = prepared.flatMap((floor) => floor.graph.destinations
    .filter((place) => place.in_use !== false && place.reachable !== false)
    .map((place) => ({ ...place, floor: floor.floor_number, floorName: floor.name })))
  // With the Ramanujan floors loaded, its campus label (an outdoor guess) gives way to the bridge entrance.
  const indoorNames = new Set(annexes.map((annex) => annex.building.building))
  if (outside) {
    destinations.push(...site.destinations
      .filter((place) => !indoorNames.has(place.name))
      .map((place) => ({ ...place, floor: SITE, floorName: 'Outside (campus)' })))
  }
  const kioskFloor = byFloor.get(building.kiosk_floor)
  return {
    building,
    floors: prepared,
    // Display-only floors are rendered beside the route, but never enter the
    // routing graph or destination search.
    displayFloors: annexes.flatMap((annex) => annex.displayFloors ?? []),
    byFloor,
    nodes,
    shafts,
    verticalEdge,
    linkEdge,
    bridges: links.filter((item) => item.kind === 'bridge'),
    site: outside,
    destinations,
    kiosk: { ...kioskFloor.graph.kiosk, floor: building.kiosk_floor },
    links,
    buildAdjacency: makeAdjacency,
    adjacency: makeAdjacency('any'),
    stepFreeAdjacency: makeAdjacency('stepFree'),
    evacuationAdjacency: makeAdjacency('evacuate'),
    closures: [],
  }
}

function decodeMask(spec) {
  if (!spec) return null
  const bytes = Uint8Array.from(atob(spec.bits_base64), (char) => char.charCodeAt(0))
  return { ...spec, bytes }
}

function isWalkable(mask, [x, y]) {
  const col = Math.floor((x - mask.origin_xy[0]) / mask.cell_m)
  const row = Math.floor((y - mask.origin_xy[1]) / mask.cell_m)
  if (row < 0 || col < 0 || row >= mask.rows || col >= mask.cols) return false
  const bit = row * mask.cols + col
  return (mask.bytes[bit >> 3] >> (7 - (bit & 7))) & 1
}

function visible(mask, a, b) {
  const steps = Math.ceil(dist(a, b) / (mask.cell_m / 2))
  for (let i = 1; i < steps; i += 1) {
    const t = i / steps
    if (!isWalkable(mask, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])) return false
  }
  return true
}

// Greedy string-pulling: from each point jump to the farthest later point that
// is visible across walkable cells. Removes the centreline's zigzags without
// letting the line cut through a wall.
function smoothPath(mask, points) {
  if (!mask || points.length < 3) return points
  const result = [points[0]]
  let i = 0
  while (i < points.length - 1) {
    let next = i + 1
    for (let j = points.length - 1; j > i + 1; j -= 1) {
      if (visible(mask, points[i], points[j])) { next = j; break }
    }
    result.push(points[next])
    i = next
  }
  return result
}

/** Bounding box of the points, grown to at least minSize metres on each axis. */
export function routeBounds(points, minSize = 30, pad = 6) {
  const xs = points.map(([x]) => x)
  const ys = points.map(([, y]) => y)
  let minX = Math.min(...xs) - pad
  let maxX = Math.max(...xs) + pad
  let minY = Math.min(...ys) - pad
  let maxY = Math.max(...ys) + pad
  const growX = Math.max(0, minSize - (maxX - minX)) / 2
  const growY = Math.max(0, minSize * 0.6 - (maxY - minY)) / 2
  minX -= growX; maxX += growX; minY -= growY; maxY += growY
  return { minX, maxX, minY, maxY }
}

class MinHeap {
  constructor() { this.items = [] }
  get size() { return this.items.length }
  push(item) {
    const items = this.items
    items.push(item)
    let i = items.length - 1
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (items[parent].cost <= items[i].cost) break
      ;[items[parent], items[i]] = [items[i], items[parent]]
      i = parent
    }
  }
  pop() {
    const items = this.items
    const top = items[0]
    const last = items.pop()
    if (items.length) {
      items[0] = last
      let i = 0
      for (;;) {
        const left = 2 * i + 1
        const right = left + 1
        let smallest = i
        if (left < items.length && items[left].cost < items[smallest].cost) smallest = left
        if (right < items.length && items[right].cost < items[smallest].cost) smallest = right
        if (smallest === i) break
        ;[items[smallest], items[i]] = [items[i], items[smallest]]
        i = smallest
      }
    }
    return top
  }
}

/**
 * Dijkstra shortest path over the walkable graph: `{ path, cost, goal }` or
 * null. `goal` is one node id, or a Set of them (then the nearest one is reached).
 */
export function dijkstra(adjacency, start, goal) {
  const isGoal = goal instanceof Set ? (id) => goal.has(id) : (id) => id === goal
  const costs = new Map([[start, 0]])
  const previous = new Map()
  const heap = new MinHeap()
  let reached = null
  heap.push({ id: start, cost: 0 })
  while (heap.size) {
    const { id, cost } = heap.pop()
    if (cost > costs.get(id)) continue
    if (isGoal(id)) { reached = id; break }
    for (const { to, weight } of adjacency.get(id) || []) {
      const next = cost + weight
      if (next < (costs.get(to) ?? Infinity)) {
        costs.set(to, next)
        previous.set(to, id)
        heap.push({ id: to, cost: next })
      }
    }
  }
  if (reached === null) return null
  const path = [reached]
  while (path[0] !== start) path.unshift(previous.get(path[0]))
  return { path, cost: costs.get(reached), goal: reached }
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])

function dedupe(points) {
  return points.filter((point, index) => index === 0 || dist(point, points[index - 1]) > 0.05)
}

function simplify(points, tolerance) {
  if (points.length < 3) return points
  const [x0, y0] = points[0]
  const [x1, y1] = points.at(-1)
  const length = Math.hypot(x1 - x0, y1 - y0) || 1
  let worst = 0
  let index = 0
  for (let i = 1; i < points.length - 1; i += 1) {
    const d = Math.abs((x1 - x0) * (points[i][1] - y0) - (y1 - y0) * (points[i][0] - x0)) / length
    if (d > worst) { worst = d; index = i }
  }
  if (worst <= tolerance) return [points[0], points.at(-1)]
  return [...simplify(points.slice(0, index + 1), tolerance).slice(0, -1), ...simplify(points.slice(index), tolerance)]
}

const heading = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0])

function turnAngle(from, to) {
  const angle = (to - from) * 180 / Math.PI
  return ((angle + 540) % 360) - 180
}

function turnText(angle) {
  const side = angle > 0 ? 'left' : 'right'
  if (Math.abs(angle) > 150) return 'Turn around'
  return Math.abs(angle) < 70 ? `Bear ${side}` : `Turn ${side}`
}

function nearestLandmark(point, destinations, excludeId) {
  let best = null
  for (const place of destinations) {
    if (place.id === excludeId || !LANDMARK_CATEGORIES.has(place.category)) continue
    const d = dist(point, place.entrance_xy || place.xy)
    if (d < 5 && (!best || d < best.d)) best = { place, d }
  }
  return best?.place || null
}

// The centreline wiggles around columns, so only announce a turn when the new
// direction differs from the current one by >= 50 degrees over a leg of at
// least 2 m; everything else is folded into "walk straight".
function walkInstructions(points) {
  const legs = simplify(points, 1.5)
  const instructions = []
  let current = null
  for (let i = 0; i < legs.length - 1; i += 1) {
    const length = dist(legs[i], legs[i + 1])
    const direction = heading(legs[i], legs[i + 1])
    const angle = current ? turnAngle(current.direction, direction) : 0
    if (!current || (Math.abs(angle) >= 50 && length >= 2)) {
      current = { start: legs[i], direction, length, longest: length, angle: current ? angle : null }
      instructions.push(current)
    } else {
      current.length += length
      if (length > current.longest) { current.longest = length; current.direction = direction }
    }
  }
  return { instructions, legs }
}

/** Steps for one floor's leg. `opening(metres)` words the first instruction. */
function legSteps(points, floor, opening, landmarks, excludeId) {
  const { instructions, legs } = walkInstructions(points)
  const steps = instructions.map((item, index) => {
    const metres = Math.max(1, Math.round(item.length))
    if (index === 0) return { text: opening(metres), point: item.start, floor }
    const landmark = nearestLandmark(item.start, landmarks, excludeId)
    return { text: `${turnText(item.angle)}${landmark ? ` at ${landmark.name}` : ''} and walk about ${metres} m`, point: item.start, floor }
  })
  return { steps, legs }
}

function sideOf(legs, target) {
  const last = legs.at(-1)
  const before = legs.at(-2) || last
  const cross = (last[0] - before[0]) * (target[1] - last[1]) - (last[1] - before[1]) * (target[0] - last[0])
  return dist(last, target) < 1.5 ? 'ahead of you' : cross > 0 ? 'on your left' : 'on your right'
}

function project(point, a, b) {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const t = Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / ((dx * dx + dy * dy) || 1)))
  return [a[0] + dx * t, a[1] + dy * t]
}

// Cut the path where it passes closest to `point`, so the route does not run
// on to the snapped node and double back. Only the last few edges are tried.
function trimTail(path, point) {
  let best = { index: path.length - 1, at: path.at(-1), d: dist(path.at(-1), point) }
  for (let i = Math.max(0, path.length - 6); i < path.length - 1; i += 1) {
    const at = project(point, path[i], path[i + 1])
    const d = dist(at, point)
    if (d < best.d - 0.05) best = { index: i, at, d }
  }
  return [...path.slice(0, best.index + 1), best.at]
}

/** Split a node path into per-floor legs joined by stair/lift transitions. */
function splitByFloor(model, path) {
  const legs = []
  const transitions = []
  let liftShaft = null
  for (let i = 0; i < path.length; i += 1) {
    const node = model.nodes.get(path[i])
    if (node.shaft) { liftShaft = node.shaft; continue }  // inside a lift car
    const leg = legs.at(-1)
    if (leg && leg.floor === node.floor && !liftShaft) { leg.nodes.push(path[i]); continue }
    if (leg) {
      const entrance = model.linkEdge.get(`${path[i - 1]}|${path[i]}`)
      const shaftId = liftShaft ?? model.verticalEdge.get(`${path[i - 1]}|${path[i]}`)?.shaft
      const shaft = model.shafts.get(shaftId)
      const previous = transitions.at(-1)
      if (entrance) {
        transitions.push({ kind: entrance.kind, name: entrance.name, fromFloor: leg.floor, toFloor: node.floor, lengthM: entrance.weight })
      // Climbing several storeys of the same stair passes intermediate floors
      // with a one-node leg; fold those into a single transition.
      } else if (shaftId && previous && previous.shaft === shaftId && leg.nodes.length === 1 && previous.toFloor === leg.floor) {
        legs.pop()
        previous.toFloor = node.floor
      } else {
        transitions.push({ shaft: shaftId, kind: shaft?.kind ?? 'stairs', name: shaft?.name ?? 'the stairs', fromFloor: leg.floor, toFloor: node.floor })
      }
    }
    legs.push({ floor: node.floor, nodes: [path[i]] })
    liftShaft = null
  }
  return { legs, transitions }
}

/** "the main lift (corridor)", "Lift A", "Staircase 1 (central)": how a stair/lift is named in a sentence. */
function shaftPhrase(transition) {
  const name = transition.name
  if (transition.kind !== 'lift' || /^Lift [A-Z]$/.test(name)) return name
  return /lift/i.test(name) ? `the ${name.charAt(0).toLowerCase()}${name.slice(1)}` : `the lift (${name})`
}

function transitionText(transition) {
  if (transition.kind === 'entrance') {
    const door = transition.name.toLowerCase()
    return transition.toFloor === SITE ? `Go out through the ${door}` : `Go into the M. George Block through the ${door}`
  }
  if (transition.kind === 'bridge') {
    // The buildings' floor numbers differ across the bridge, so say where you arrive.
    return isRamanujan(transition.toFloor)
      ? `Cross the bridge into Ramanujan Block; you arrive on its ${storeyName(transition.toFloor)}`
      : `Cross the bridge back into the M. George Block; you arrive on its ${storeyName(transition.toFloor)}`
  }
  // "Take the main lift (corridor) up…", "Take Lift A up…", "Take Staircase 1 (central) up…"
  return `Take ${shaftPhrase(transition)} ${goesUp(transition) ? 'up' : 'down'} to the ${storeyName(transition.toFloor)}`
}

// Walkways between graphs (entrance, bridge) are walked at normal speed; see lengthM.
function transitionSeconds(transition) {
  if (transition.kind === 'entrance' || transition.kind === 'bridge') return 0
  const storeys = Math.abs(levelOf(transition.toFloor) - levelOf(transition.fromFloor))
  return transition.kind === 'lift' ? LIFT_WAIT_SECONDS + LIFT_SECONDS_PER_FLOOR * storeys : STAIR_SECONDS_PER_FLOOR * storeys
}

/**
 * Route from the fixed kiosk to any destination in the building.
 * `stepFree` uses lifts only. Returns per-floor legs (points in metres),
 * the stair/lift transitions between them, steps, distance and time.
 */
export function routeFromKiosk(model, destination, options) {
  return routeFrom(model, kioskStart(model), destination, options)
}

/**
 * Where a route starts from a position on `floor` (a GPS fix outside, or a
 * point on a floor plan): the nearest walkable-graph node in plain sight,
 * else the nearest one. Null for an unknown floor.
 */
export function startAt(model, floor, xy, opening = 'From where you are') {
  const plan = model.byFloor.get(floor)
  if (!plan) return null
  const byDistance = plan.graph.nodes.map((node) => ({ node, d: dist([node.x, node.y], xy) })).sort((a, b) => a.d - b.d)
  if (!byDistance.length) return null
  const { node } = byDistance.slice(0, 12).find(({ node: n }) => visible(plan.mask, xy, [n.x, n.y])) ?? byDistance[0]
  return { node: node.id, xy, approach_xy: [node.x, node.y], opening }
}

/** Where a route starts from a position outside (a GPS fix in map metres). Null without campus paths. */
export function siteStart(model, xy) {
  return model.site ? startAt(model, SITE, xy) : null
}

/**
 * Route from `start` ({ node, xy, approach_xy, opening }: the kiosk, or a
 * position from siteStart) to `destination`, as legs, transitions and steps.
 */
export function routeFrom(model, start, destination, { stepFree = false, evacuate = false, objective = 'shortest' } = {}) {
  const mode = evacuate ? 'evacuate' : stepFree ? 'stepFree' : 'any'
  const adjacency = model.buildAdjacency
    ? model.buildAdjacency(mode, null, objective)
    : evacuate ? model.evacuationAdjacency : stepFree ? model.stepFreeAdjacency : model.adjacency
  const result = dijkstra(adjacency, start.node, destination.node)
  if (!result) return null
  const { legs: nodeLegs, transitions } = splitByFloor(model, result.path)

  const legs = nodeLegs.map((leg, index) => {
    const floor = model.byFloor.get(leg.floor)
    let points = leg.nodes.map((id) => model.nodes.get(id).xy)
    const first = index === 0
    const last = index === nodeLegs.length - 1
    if (first) points = [start.xy, start.approach_xy, ...trimTail([...points].reverse(), start.approach_xy).reverse()]
    if (last) {
      points = [...trimTail(points, destination.approach_xy), destination.approach_xy]
      // Only draw into the room when the label itself is reachable in a straight line.
      if (!destination.entrance_xy && destination.anchor_walkable && destination.line_of_sight) points.push(destination.xy)
    }
    points = smoothPath(floor.mask, dedupe(points))
    const distanceM = points.slice(1).reduce((sum, point, i) => sum + dist(points[i], point), 0)
    return { floor: leg.floor, floorName: floor.name, points, distanceM }
  })

  const steps = []
  legs.forEach((leg, index) => {
    const floor = model.byFloor.get(leg.floor)
    const arriving = transitions[index - 1]
    const opening = index === 0
      ? (m) => `${start.opening}, follow the ${leg.floor === SITE ? 'path' : 'line'} for about ${m} m`
      : arriving.kind === 'entrance'
        ? (m) => (leg.floor === SITE ? `Outside, follow the path for about ${m} m` : `Inside, follow the line for about ${m} m`)
        : arriving.kind === 'bridge'
          ? (m) => `After the bridge, follow the line for about ${m} m`
        : (m) => `On the ${leg.floorName}, leave the ${arriving.kind === 'lift' ? 'lift' : 'stairs'} and follow the line for about ${m} m`
    const { steps: walk, legs: simplified } = legSteps(leg.points, leg.floor, opening, floor.graph.destinations, destination.id)
    // `leg` ties each step to the stretch of route it covers (see stepStretch).
    steps.push(...walk.map((step) => ({ ...step, leg: index })))
    if (index < legs.length - 1) {
      steps.push({ text: transitionText(transitions[index]), point: leg.points.at(-1), floor: leg.floor, transition: transitions[index], leg: index })
    } else {
      steps.push({ text: `${destination.name} is ${sideOf(simplified, destination.entrance_xy || destination.xy)}`, point: leg.points.at(-1), floor: leg.floor, leg: index })
    }
  })

  const distanceM = legs.reduce((sum, leg) => sum + leg.distanceM, 0) + transitions.reduce((sum, t) => sum + (t.lengthM ?? 0), 0)
  return {
    algorithm: 'dijkstra',
    objective,
    objectiveCost: result.cost,
    stepFree,
    evacuate,
    legs,
    transitions,
    floors: legs.map((leg) => leg.floor),
    distanceM,
    durationS: distanceM / WALK_SPEED_MPS + transitions.reduce((sum, t) => sum + transitionSeconds(t), 0),
    steps,
  }
}

// ---- Closures and the way out --------------------------------------------

/** Shortest distance from `p` to the segment a–b (metres). */
function segmentDistance(p, a, b) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / ((dx * dx + dy * dy) || 1)))
  return dist(p, [a[0] + dx * t, a[1] + dy * t])
}

const CLOSURE_TYPES = new Set(['area', 'shaft', 'link'])
const AREA_RADIUS_M = { min: 1, max: 25 }

/**
 * A copy of `model` whose routes avoid `closures`, set by staff:
 *   { id, type: 'area', floor, xy: [x, y], radius_m, reason }  a stretch of corridor closed off
 *   { id, type: 'shaft', shaft, reason }                        a staircase or lift out of use
 *   { id, type: 'link', name, reason }                          the bridge or the main entrance
 * Unknown or malformed closures are dropped. Each kept one gains `label` (what
 * is closed, in words) and `marks` ([{ floor, xy, radius }]: where to draw it);
 * `closedPlaces` maps places inside a closed area to their closure.
 */
export function applyClosures(model, closures = []) {
  const base = model.base ?? model
  const kept = []
  for (const closure of Array.isArray(closures) ? closures : []) {
    if (!closure || !CLOSURE_TYPES.has(closure.type)) continue
    if (closure.type === 'area') {
      const floor = base.byFloor.get(closure.floor)
      const [x, y] = closure.xy ?? []
      if (!floor || !Number.isFinite(x) || !Number.isFinite(y)) continue
      const radius = Math.min(AREA_RADIUS_M.max, Math.max(AREA_RADIUS_M.min, Number(closure.radius_m) || 4))
      const near = floor.graph.destinations
        .map((place) => ({ place, d: dist([x, y], place.approach_xy ?? place.xy) }))
        .filter((item) => item.d < 15).sort((a, b) => a.d - b.d)[0]?.place
      kept.push({ ...closure, radius_m: radius, label: closure.label || (near ? `Corridor near ${near.name}` : `Part of the ${floor.name}`), marks: [{ floor: closure.floor, xy: [x, y], radius }] })
    } else if (closure.type === 'shaft') {
      const shaft = base.shafts.get(closure.shaft)
      if (!shaft) continue
      // One mark per floor, where the stairs or lift meet that floor's corridor.
      const perFloor = new Map()
      for (const edge of base.verticalEdge.values()) {
        if (edge.shaft !== closure.shaft) continue
        for (const id of [edge.from, edge.to]) {
          const node = base.nodes.get(id)
          if (node && !node.shaft && !perFloor.has(node.floor)) perFloor.set(node.floor, { floor: node.floor, xy: node.xy, radius: 1.8 })
        }
      }
      const marks = [...perFloor.values()]
      kept.push({ ...closure, label: closure.label || shaft.name, marks })
    } else {
      const item = base.links.find((link) => link.name === closure.name)
      if (!item) continue
      const from = base.nodes.get(item.from)
      const xy = item.points?.length ? item.points[Math.floor(item.points.length / 2)] : from.xy
      kept.push({ ...closure, label: closure.label || item.name.charAt(0).toUpperCase() + item.name.slice(1), marks: [{ floor: from.floor, xy, radius: 2 }] })
    }
  }
  if (!kept.length) return base

  const areas = kept.filter((item) => item.type === 'area')
  const shafts = new Set(kept.filter((item) => item.type === 'shaft').map((item) => item.shaft))
  const linkNames = new Set(kept.filter((item) => item.type === 'link').map((item) => item.name))
  const blocked = {
    edge: (floor, from, to) => areas.some((area) => area.floor === floor
      && segmentDistance(area.xy, base.nodes.get(from).xy, base.nodes.get(to).xy) < area.radius_m),
    shaft: (id) => shafts.has(id),
    link: (item) => linkNames.has(item.name),
  }
  const closedPlaces = new Map()
  for (const place of base.destinations) {
    const area = areas.find((item) => item.floor === place.floor && dist(item.xy, place.approach_xy ?? place.xy) < item.radius_m)
    if (area) closedPlaces.set(place.id, area)
  }
  return {
    ...base,
    base,
    closures: kept,
    closedPlaces,
    buildAdjacency: (mode, _ignored, objective) => base.buildAdjacency(mode, blocked, objective),
    adjacency: base.buildAdjacency('any', blocked),
    stepFreeAdjacency: base.buildAdjacency('stepFree', blocked),
    evacuationAdjacency: base.buildAdjacency('evacuate', blocked),
  }
}

/** Closures the usual route (ignoring them) would have run into: why a route took another way. */
export function closuresAvoided(model, start, destination, options) {
  if (!model.closures.length) return []
  const usual = routeFrom(model.base, start, destination, options)
  if (!usual) return []
  const shafts = new Set(usual.transitions.map((item) => item.shaft).filter(Boolean))
  const links = new Set(usual.transitions.filter((item) => !item.shaft).map((item) => item.name))
  return model.closures.filter((closure) => closure.type === 'shaft' ? shafts.has(closure.shaft)
    : closure.type === 'link' ? links.has(closure.name)
      : usual.legs.some((leg) => leg.floor === closure.floor && leg.points.some((point, i) => i > 0 && segmentDistance(closure.xy, leg.points[i - 1], point) < closure.radius_m)))
}

// Doors to the outside at ground level: the main entrance and the fire exits
// on M. George's Ground and First Floors (the campus paths are level with the
// First Floor). Fire exits on upper floors open onto escape stairs that are not
// mapped yet, so they are not counted as a way out.
const EXIT_FLOORS = new Set([0, 1])

/** Places that lead out of the building. */
export function exitsOf(model) {
  return model.destinations.filter((place) => (place.category === 'exit' || place.category === 'entrance')
    && EXIT_FLOORS.has(place.floor) && !model.closedPlaces?.has(place.id))
}

/** The kiosk as a route start. */
export function kioskStart(model) {
  const { kiosk } = model
  return { node: kiosk.node, xy: kiosk.xy, approach_xy: kiosk.approach_xy, opening: 'From the kiosk' }
}

/**
 * Evacuation: the route from `start` to the nearest way out, by stairs only
 * (fire escapes included, never a lift) and around closures: `{ route, exit }`,
 * or null when there is none. A way out that means climbing first is no way
 * out: that happens only where a building's own doors are not mapped yet
 * (Ramanujan Block's lower floors), so `{ route: null, unmapped: true }` then.
 */
export function routeToNearestExit(model, start = kioskStart(model)) {
  const byNode = new Map(exitsOf(model).map((place) => [place.node, place]))
  if (!byNode.size) return null
  const found = dijkstra(model.evacuationAdjacency, start.node, new Set(byNode.keys()))
  if (!found) return null
  const exit = byNode.get(found.goal)
  const route = routeFrom(model, start, exit, { evacuate: true })
  if (!route) return null
  if (route.transitions.some((transition) => transition.shaft && goesUp(transition))) return { route: null, exit: null, unmapped: true }
  return { route, exit }
}

function nearestIndex(points, point) {
  let best = 0
  for (let i = 1; i < points.length; i += 1) if (dist(points[i], point) < dist(points[best], point)) best = i
  return best
}

/**
 * The stretch of route one step covers, as [{ floor, xy }]: a walk from the
 * step's point to the next step's, or for stairs/lifts/doors the hop from the
 * end of one floor's leg to the start of the next.
 */
/**
 * Where a position outside (map metres) lies on the route's outdoor stretches:
 * { stepIndex, xy (nearest point on the route), offM (distance from it) }, or
 * null when the route never goes outside. Of nearly equal matches the later step wins.
 */
export function locateOnRoute(route, xy) {
  let best = null
  route.steps.forEach((_, stepIndex) => {
    const stretch = stepStretch(route, stepIndex).filter((point) => point.floor === SITE).map((point) => point.xy)
    const segments = stretch.length > 1 ? stretch.slice(1).map((b, i) => [stretch[i], b]) : stretch.map((a) => [a, a])
    for (const [a, b] of segments) {
      const near = project(xy, a, b)
      const offM = dist(near, xy)
      if (!best || offM < best.offM + 1) best = { stepIndex, xy: near, offM }
    }
  })
  return best
}

export function stepStretch(route, index) {
  const step = route.steps[index]
  const points = route.legs[step.leg].points
  if (step.transition) {
    const next = route.legs[step.leg + 1]
    return [{ floor: step.floor, xy: points.at(-1) }, { floor: next.floor, xy: next.points[0] }]
  }
  const following = route.steps[index + 1]
  const from = nearestIndex(points, step.point)
  const to = following && following.leg === step.leg && !following.transition ? nearestIndex(points, following.point) : points.length - 1
  return points.slice(from, Math.max(from, to) + 1).map((xy) => ({ floor: step.floor, xy }))
}

const PICK_NEAR_M = { indoor: 4, site: 12 }

/**
 * The place a tap on the 3D map means: on a floor, the place whose room
 * contains the point (the smallest room, then the nearest label in it); else
 * the nearest offered place within a few metres. Null when nothing is close.
 */
export function placeAt(model, floor, xy) {
  const offered = model.destinations.filter((place) => place.floor === floor && !['stairs', 'lift', 'exit'].includes(place.category))
  const byId = new Map(offered.map((place) => [place.id, place]))
  const near = (place) => dist(place.entrance_xy || place.xy, xy)
  const rooms = (model.byFloor.get(floor)?.rooms?.regions ?? []).filter(({ bbox: [x0, y0, x1, y1], destinations }) =>
    xy[0] >= x0 && xy[0] <= x1 && xy[1] >= y0 && xy[1] <= y1 && destinations.some((id) => byId.has(id)))
  const area = ({ bbox: [x0, y0, x1, y1] }) => (x1 - x0) * (y1 - y0)
  const room = rooms.sort((a, b) => area(a) - area(b))[0]
  const candidates = room ? room.destinations.map((id) => byId.get(id)).filter(Boolean) : offered.filter((place) => near(place) <= PICK_NEAR_M[floor === SITE ? 'site' : 'indoor'])
  return candidates.sort((a, b) => near(a) - near(b))[0] ?? null
}

/** Case-insensitive match on every typed word, against name, category and room number. */
export function searchDestinations(destinations, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return destinations
  return destinations.filter((place) => {
    const haystack = `${place.name} ${CATEGORY_LABELS[place.category] || place.category} ${place.floorName ?? ''} ${place.pdf_no ?? ''}`.toLowerCase()
    return words.every((word) => haystack.includes(word))
  })
}

export function formatDuration(seconds) {
  const minutes = Math.max(1, Math.round(seconds / 60))
  return seconds < 45 ? 'under 1 min' : `${minutes} min`
}

/** One plain sentence: how to get there and how long it takes. */
export function routeSummary(route, destination) {
  const parts = route.transitions.map((t) => {
    if (t.kind === 'entrance') return t.toFloor === SITE ? 'go out through the main entrance' : 'go back in through the main entrance'
    if (t.kind === 'bridge') return `cross the bridge into ${isRamanujan(t.toFloor) ? 'Ramanujan Block' : 'the M. George Block'} (its ${storeyName(t.toFloor)})`
    return `take ${shaftPhrase(t)} ${goesUp(t) ? 'up' : 'down'} to the ${storeyName(t.toFloor)}`
  })
  // "about 3 min", but "under 1 min" on its own.
  const duration = formatDuration(route.durationS)
  const time = duration.startsWith('under') ? duration : `about ${duration}`
  if (!parts.length) return `${destination.name} is on this floor, ${time} away. Follow the walking person.`
  const first = parts[0].charAt(0).toUpperCase() + parts[0].slice(1)
  return `${[first, ...parts.slice(1)].join(', then ')}. ${destination.name} is ${time} away.`
}

/** Which building a floor key belongs to, for grouping floors in the 3D view. */
const buildingOf = (floor) => (isRamanujan(floor) ? 'ramanujan' : 'mgeorge')

/** Floors to stack, camera focus and campus flag for showing a route in 3D. */
export function routeScene(model, route, destination) {
  const outside = route.floors.includes(SITE)
  const indoor = route.floors.filter((floor) => floor !== SITE)
  if (outside && model.site) indoor.push(model.site.level_floor)
  // In each building the route passes through, show every floor between its lowest and highest.
  const span = new Map()
  for (const floor of indoor) {
    const [low, high] = span.get(buildingOf(floor)) ?? [Infinity, -Infinity]
    span.set(buildingOf(floor), [Math.min(low, levelOf(floor)), Math.max(high, levelOf(floor))])
  }
  const displayFloors = span.has('ramanujan') ? (model.displayFloors ?? []).map((floor) => floor.floor_number) : []
  const routePoints = [...route.legs.flatMap((leg) => leg.points), destination.entrance_xy || destination.xy]
  const routeFocus = routeBounds(routePoints, 30, outside ? 15 : 4)
  const slabPoints = span.has('ramanujan') ? (model.displayFloors ?? []).flatMap((floor) => floor.slab_polygon) : []
  const focus = slabPoints.length ? {
    minX: Math.min(routeFocus.minX, ...slabPoints.map(([x]) => x)) - 3,
    maxX: Math.max(routeFocus.maxX, ...slabPoints.map(([x]) => x)) + 3,
    minY: Math.min(routeFocus.minY, ...slabPoints.map(([, y]) => y)) - 3,
    maxY: Math.max(routeFocus.maxY, ...slabPoints.map(([, y]) => y)) + 3,
  } : routeFocus
  return {
    outside,
    floors: [...new Set([...model.floors.map((floor) => floor.floor_number).filter((key) => {
      const range = span.get(buildingOf(key))
      return range && levelOf(key) >= range[0] && levelOf(key) <= range[1]
    }), ...displayFloors])],
    focus,
  }
}

// Phone hand-off: the kiosk shows a QR code for one route. The link carries
// only the destination, the lifts-only choice and an expiry time; the source
// is always the kiosk.
export const PHONE_LINK_MINUTES = 45
export const PHONE_ROUTE_PATH = '/route'

/**
 * The address phones open QR links on: the address this page was opened on,
 * so opening the kiosk at the computer's network address (or the deployed
 * site) always works, even after the network address changes. Only when the
 * kiosk runs on localhost, which phones cannot reach, VITE_NAVIKA_BASE_URL is used.
 */
export function phoneBaseUrl(origin = window.location.origin, configured = import.meta.env?.VITE_NAVIKA_BASE_URL?.trim()) {
  const local = /^https?:\/\/(localhost|127\.|\[::1\])/.test(origin)
  return local && configured ? configured : origin
}

export function phoneRouteUrl(destination, { stepFree = false, evacuate = false, objective = 'shortest', graphVersion = null, now = Date.now() } = {}) {
  const base = phoneBaseUrl()
  const url = new URL(PHONE_ROUTE_PATH, base)
  url.search = new URLSearchParams({
    to: destination.id,
    ...(stepFree ? { lifts: '1' } : {}),
    ...(evacuate ? { exit: '1' } : {}),
    ...(objective === 'fastest' && !evacuate ? { objective: 'fastest' } : {}),
    ...(graphVersion ? { graph: graphVersion } : {}),
    until: String(Math.floor(now / 1000) + PHONE_LINK_MINUTES * 60),
  }).toString()
  return url.toString()
}

/** `{ to, stepFree, evacuate, expiresAt }` from a phone link, or null when it is malformed. */
export function readPhoneLink(search) {
  const params = new URLSearchParams(search)
  const to = params.get('to')
  const until = Number(params.get('until'))
  if (!to || !Number.isFinite(until) || until <= 0) return null
  return {
    to,
    stepFree: params.get('lifts') === '1',
    evacuate: params.get('exit') === '1',
    objective: params.get('objective') === 'fastest' ? 'fastest' : 'shortest',
    graphVersion: params.get('graph') || null,
    expiresAt: until * 1000,
  }
}
