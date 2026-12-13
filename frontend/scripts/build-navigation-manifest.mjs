import { createHash } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const frontendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = path.join(frontendDir, 'public', 'data')
const outputFile = path.join(dataDir, 'navigation_manifest.json')

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const assert = (condition, message) => {
  if (!condition) throw new Error(`Navigation data validation failed: ${message}`)
}

async function readJson(relativePath) {
  const bytes = await readFile(path.join(dataDir, relativePath))
  return { value: JSON.parse(bytes.toString('utf8')), bytes }
}

function validateEdges(edges, nodeIds, source) {
  assert(Array.isArray(edges), `${source} must contain an edges array`)
  for (const [index, edge] of edges.entries()) {
    assert(nodeIds.has(edge.from), `${source} edge ${index} references missing node ${edge.from}`)
    assert(nodeIds.has(edge.to), `${source} edge ${index} references missing node ${edge.to}`)
    assert(Number.isFinite(edge.weight_m) && edge.weight_m >= 0, `${source} edge ${index} has invalid weight_m`)
  }
}

async function readBuilding(name) {
  const buildingFile = `${name}/building.json`
  const { value: building, bytes } = await readJson(buildingFile)
  assert(Array.isArray(building.floors) && building.floors.length, `${buildingFile} has no floors`)
  const nodeIds = new Set()
  const graphFiles = []
  const floorSummaries = []
  const routeEdges = []
  const destinations = []
  let kioskNode = null

  for (const floor of building.floors) {
    const graphPath = path.posix.join(name, floor.graph)
    const { value: graph, bytes: graphBytes } = await readJson(graphPath)
    assert(Array.isArray(graph.nodes), `${graphPath} has no nodes`)
    const floorNodeIds = new Set(graph.nodes.map((node) => node.id))
    assert(floorNodeIds.size === graph.nodes.length, `${graphPath} has duplicate node IDs`)
    for (const node of graph.nodes) {
      assert(Number.isFinite(node.x) && Number.isFinite(node.y), `${graphPath} node ${node.id} has invalid coordinates`)
      assert(!nodeIds.has(node.id), `${graphPath} reuses node ID ${node.id} from another floor`)
      nodeIds.add(node.id)
    }
    validateEdges(graph.edges, floorNodeIds, graphPath)
    routeEdges.push(...graph.edges.map((edge) => [edge.from, edge.to]))
    for (const destination of graph.destinations ?? []) {
      assert(floorNodeIds.has(destination.node), `${graphPath} destination ${destination.id} references missing node ${destination.node}`)
      if (destination.reachable !== false && destination.in_use !== false) destinations.push({ id: destination.id, name: destination.name, floor: floor.floor_number, node: destination.node })
    }
    if (floor.floor_number === building.kiosk_floor) kioskNode = graph.kiosk?.node ?? null
    graphFiles.push({ path: graphPath, bytes: graphBytes })
    floorSummaries.push({ floor: floor.floor_number, nodes: graph.nodes.length, edges: graph.edges.length, review_status: graph.review_status ?? 'unspecified' })
  }
  if (building.kiosk_floor !== undefined) assert(kioskNode && nodeIds.has(kioskNode), `${buildingFile} kiosk does not point to a known floor node`)

  const shaftIds = new Set((building.shafts ?? []).map((shaft) => shaft.id))
  for (const node of building.vertical_nodes ?? []) {
    assert(typeof node.id === 'string' && node.id, `${buildingFile} has a vertical node without an ID`)
    assert(shaftIds.has(node.shaft), `${buildingFile} vertical node ${node.id} references missing shaft ${node.shaft}`)
    assert(!nodeIds.has(node.id), `${buildingFile} reuses vertical node ID ${node.id}`)
    nodeIds.add(node.id)
  }
  for (const edge of building.vertical_edges ?? []) {
    assert(nodeIds.has(edge.from) && nodeIds.has(edge.to), `${buildingFile} vertical edge references a missing node`)
    assert(shaftIds.has(edge.shaft), `${buildingFile} vertical edge references missing shaft ${edge.shaft}`)
    assert(Number.isFinite(edge.weight_m) && edge.weight_m >= 0, `${buildingFile} has an invalid vertical edge weight`)
    if (building.shafts.find((shaft) => shaft.id === edge.shaft)?.routable) routeEdges.push([edge.from, edge.to])
  }
  return {
    name: building.building ?? building.name ?? name,
    building,
    nodeIds,
    floorSummaries,
    routeEdges,
    destinations,
    kioskNode,
    files: [{ path: buildingFile, bytes }, ...graphFiles],
    review_status: building.review_status ?? 'unspecified',
    vertical_edge_count: (building.vertical_edges ?? []).length,
  }
}

async function buildNavigationManifest() {
  const mgeorge = await readBuilding('MGeorge_nav')
  const ramanujan = await readBuilding('Ramanujan_nav')
  const sitePath = 'MGeorge_nav/site_graph.json'
  const { value: site, bytes: siteBytes } = await readJson(sitePath)
  const siteNodeIds = new Set((site.nodes ?? []).map((node) => node.id))
  assert(siteNodeIds.size === (site.nodes ?? []).length, `${sitePath} has duplicate node IDs`)
  for (const id of ramanujan.nodeIds) assert(!mgeorge.nodeIds.has(id), `combined building graphs reuse node ID ${id}`)
  for (const id of siteNodeIds) assert(!mgeorge.nodeIds.has(id) && !ramanujan.nodeIds.has(id), `campus graph reuses node ID ${id}`)
  validateEdges(site.edges, siteNodeIds, sitePath)
  const routeEdges = [...mgeorge.routeEdges, ...ramanujan.routeEdges, ...site.edges.map((edge) => [edge.from, edge.to])]
  const allNodeIds = new Set([...mgeorge.nodeIds, ...ramanujan.nodeIds, ...siteNodeIds])
  const destinations = [...mgeorge.destinations, ...ramanujan.destinations]
  for (const destination of site.destinations ?? []) {
    assert(siteNodeIds.has(destination.node), `${sitePath} destination ${destination.id} references missing node ${destination.node}`)
    if (destination.reachable !== false && destination.in_use !== false) destinations.push({ id: destination.id, name: destination.name, floor: 'site', node: destination.node })
  }
  for (const link of site.links ?? []) {
    assert(mgeorge.nodeIds.has(link.indoor_node), `${sitePath} entrance link references missing indoor node ${link.indoor_node}`)
    assert(siteNodeIds.has(link.site_node), `${sitePath} entrance link references missing outdoor node ${link.site_node}`)
    assert(Number.isFinite(link.weight_m) && link.weight_m >= 0, `${sitePath} entrance link has invalid weight`)
    routeEdges.push([link.indoor_node, link.site_node])
  }

  for (const link of ramanujan.building.links ?? []) {
    assert(mgeorge.nodeIds.has(link.from_node), `Ramanujan bridge references missing M. George node ${link.from_node}`)
    assert(ramanujan.nodeIds.has(link.to_node), `Ramanujan bridge references missing Ramanujan node ${link.to_node}`)
    assert(Number.isFinite(link.weight_m) && link.weight_m >= 0, `Ramanujan bridge ${link.name} has an invalid weight`)
    routeEdges.push([link.from_node, link.to_node])
  }

  const adjacency = new Map([...allNodeIds].map((id) => [id, []]))
  for (const [from, to] of routeEdges) {
    assert(adjacency.has(from) && adjacency.has(to), `route edge references a node outside the combined graph (${from}, ${to})`)
    adjacency.get(from).push(to)
    adjacency.get(to).push(from)
  }
  const reachable = new Set()
  if (mgeorge.kioskNode && adjacency.has(mgeorge.kioskNode)) {
    const queue = [mgeorge.kioskNode]
    reachable.add(mgeorge.kioskNode)
    while (queue.length) {
      for (const next of adjacency.get(queue.shift())) {
        if (!reachable.has(next)) { reachable.add(next); queue.push(next) }
      }
    }
  }
  const unreachableDestinations = destinations.filter((place) => !reachable.has(place.node))

  const files = [...mgeorge.files, ...ramanujan.files, { path: sitePath, bytes: siteBytes }]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map(({ path: filePath, bytes }) => ({ path: filePath, sha256: sha256(bytes), bytes: bytes.byteLength }))
  const versionMaterial = files.map((file) => `${file.path}\0${file.sha256}\n`).join('')
  const manifest = {
    schema_version: 'navika-navigation-manifest-1',
    graph_version: `nav-${sha256(versionMaterial).slice(0, 16)}`,
    generated_from: 'frontend/public/data/MGeorge_nav, Ramanujan_nav, and campus walkable graph JSON',
    review_status: 'auto_generated_requires_review',
    validation: {
      passed: true,
      unreachable_destination_count: unreachableDestinations.length,
      unreachable_destinations: unreachableDestinations,
      note: 'References, non-negative costs, and graph reachability from the kiosk were checked; physical walkability is not established by this check.',
    },
    buildings: [mgeorge, ramanujan].map((building) => ({
      name: building.name,
      review_status: building.review_status,
      floors: building.floorSummaries,
      vertical_edges: building.vertical_edge_count,
    })),
    outdoor: { nodes: site.nodes.length, edges: site.edges.length, review_status: site.review_status ?? 'unspecified' },
    files,
  }
  return manifest
}

const manifest = await buildNavigationManifest()
const temporary = `${outputFile}.tmp`
await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`)
await rename(temporary, outputFile)
console.log(`${manifest.graph_version}: validated ${manifest.files.length} graph inputs -> ${outputFile}`)
