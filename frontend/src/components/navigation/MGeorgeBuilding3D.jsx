import { Suspense, useCallback, useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Billboard, Html, Line, OrbitControls, Text, useGLTF, useTexture } from '@react-three/drei'
import { CLOSED_RED, EXIT_GREEN, EXIT_GREEN_EDGE, NAV_BLUE, NAV_BLUE_EDGE, NAV_SPEED_MPS, NAV_WALKED, cumulativeLengths, pointAlong, routeProgress } from './navigationStyle'
import { levelOf as levelOfFloor, terrainHeight } from '../../services/mgeorgeRoute'
import { sceneSun, sunMoment } from '../../services/campusSun'
import VerticalCores from './VerticalCores'
import CampusBlocks from './CampusBlocks'
import CampusOsmLayer from './CampusOsmLayer'
import CampusGround from './CampusGround'
import { lampSpots } from './campusLamps'

// Same look as the Ramanujan viewer (ramanujan-viewer/src/App.tsx): dark scene,
// extruded brick walls, room floors coloured by type, floating labels.
const BACKGROUND = '#202025'
const WALL_COLOUR = '#B86F70'
const WINDOW_COLOUR = '#79b7c4'
const STAIR_COLOUR = '#9b7bd1'
const WALL_HEIGHT = 2.8
const ROUTE_WALL_HEIGHT = 2.0 // lower walls while showing a route, so they hide less of it
const FLOOR_GAP = 9 // display spacing between stacked floors (exploded view, not real storey height)
const LABEL_HEIGHT = 3.4
const LABEL_FONT = '/fonts/NotoSans-Bold.ttf'
const BRAND = '#d8151c'

const GROUP_BY_CATEGORY = {
  lab: 'teaching', classroom: 'teaching', hall: 'teaching',
  office: 'office', department: 'office', library: 'office', service: 'office',
  facility: 'office', food: 'office',
  stairs: 'connector', lift: 'connector', exit: 'connector',
  toilet: 'toilet', circulation: 'corridor', entrance: 'corridor',
}

const xz = ([x, y], height = 0) => [x, height, -y]

function WallMeshes({ segments, color, height, thickness, opacity = 1 }) {
  const meshRef = useRef()
  useEffect(() => {
    const mesh = meshRef.current
    if (!mesh) return
    const matrix = new THREE.Matrix4()
    const quaternion = new THREE.Quaternion()
    const up = new THREE.Vector3(0, 1, 0)
    segments.forEach(([x1, y1, x2, y2], index) => {
      quaternion.setFromAxisAngle(up, Math.atan2(y2 - y1, x2 - x1))
      matrix.compose(new THREE.Vector3((x1 + x2) / 2, height / 2, -(y1 + y2) / 2), quaternion, new THREE.Vector3(Math.hypot(x2 - x1, y2 - y1), height, thickness))
      mesh.setMatrixAt(index, matrix)
    })
    mesh.instanceMatrix.needsUpdate = true
    mesh.computeBoundingSphere()
  }, [segments, height, thickness])
  return <instancedMesh ref={meshRef} args={[undefined, undefined, segments.length]}>
    <boxGeometry args={[1, 1, 1]} />
    <meshStandardMaterial color={color} roughness={1} transparent={opacity < 1} opacity={opacity} />
  </instancedMesh>
}

// A tap that moved further than this (in pixels) was a drag to turn the map, not a pick.
const TAP_SLOP_PX = 8

/** onClick handler giving `onPickPoint(floor, [x, y])` for a tap (not a drag) on a floor. */
const pointPicker = (onPickPoint, floor) => (onPickPoint ? (event) => {
  if (event.delta > TAP_SLOP_PX) return
  event.stopPropagation()
  onPickPoint(floor, [event.point.x, -event.point.z])
} : undefined)

function RoomFloor({ rooms, base, onClick }) {
  const texture = useTexture(`${base}/${rooms.texture.file}`, (loaded) => {
    loaded.colorSpace = THREE.SRGBColorSpace
    loaded.anisotropy = 8
  })
  const { origin_xy: [x0, y0], width_m: width, height_m: height } = rooms.texture
  return <mesh rotation={[-Math.PI / 2, 0, 0]} position={[x0 + width / 2, 0.01, -(y0 + height / 2)]} onClick={onClick}>
    <planeGeometry args={[width, height]} />
    <meshStandardMaterial map={texture} transparent alphaTest={0.5} roughness={1} metalness={0} side={THREE.DoubleSide} />
  </mesh>
}

function RoomLabels({ destinations, rooms, highlightId, onPick, scale = 1 }) {
  // Label room = the detected room's width, split between the places sharing it.
  const roomSpace = useMemo(() => {
    const space = new Map()
    for (const region of rooms?.regions || []) {
      const share = Math.max(1, region.destinations.length)
      const width = region.bbox[2] - region.bbox[0]
      for (const id of region.destinations) space.set(id, { width: share > 1 ? Math.min(width / share, 8) : width, alone: share === 1 })
    }
    return space
  }, [rooms])
  return destinations.map((place) => {
    const highlighted = place.id === highlightId
    const space = roomSpace.get(place.id) ?? { width: 6, alone: false }
    const width = Math.max(3, Math.min(space.width, 14))
    // Enlarge labels only where a place has a large room to itself.
    const roomScale = space.alone && width >= 8 ? scale : 1
    const fontSize = highlighted ? 1.5 * scale : Math.max(0.6, Math.min(1.05, width / 9)) * roomScale
    const colour = highlighted ? '#ffffff' : rooms?.colours?.[GROUP_BY_CATEGORY[place.category]] ?? '#DEE2E6'
    // The destination's name floats above its map pin.
    return <Billboard key={place.id} position={xz(highlighted ? place.entrance_xy || place.xy : place.xy, highlighted ? LABEL_HEIGHT + 9 : LABEL_HEIGHT)}>
      <Text font={LABEL_FONT} fontSize={fontSize} color={colour} outlineWidth={highlighted ? 0.12 : 0.07} outlineColor={highlighted ? BRAND : BACKGROUND}
        maxWidth={width} textAlign="center" anchorX="center" anchorY="middle"
        onClick={onPick ? (event) => { event.stopPropagation(); onPick(place) } : undefined}
        onPointerOver={onPick ? () => { document.body.style.cursor = 'pointer' } : undefined}
        onPointerOut={onPick ? () => { document.body.style.cursor = '' } : undefined}>
        {place.name}
      </Text>
    </Billboard>
  })
}

const BRIDGE_WIDTH_M = 3.08

/** Walkway deck between two buildings' doors (link.points[1] to link.points[2]). */
function BridgeDeck({ link }) {
  const [, [x1, y1], [x2, y2]] = link.points
  const length = Math.hypot(x2 - x1, y2 - y1)
  return <mesh position={[(x1 + x2) / 2, -0.05, -(y1 + y2) / 2]} rotation={[0, Math.atan2(y2 - y1, x2 - x1), 0]}>
    <boxGeometry args={[length, 0.1, BRIDGE_WIDTH_M]} />
    <meshStandardMaterial color="#BDBDBD" roughness={1} />
  </mesh>
}

// Pilot: `?walls=ifc` draws a floor's IFC model (scripts/pilot_ifc_floor.py) in place of its CAD walls.
const USE_IFC = new URLSearchParams(window.location.search).get('walls') === 'ifc'

function IfcModel({ url }) {
  const { scene } = useGLTF(url)
  return <primitive object={scene} />
}

function FloorModel({ floor, wallHeight, showLabels, highlightId, onPick, onPickPoint, labelScale, showTag = true }) {
  const { walls, rooms, graph } = floor
  // Floor name at the north-west corner, where it stays in view.
  const tag = rooms ? [rooms.texture.origin_xy[0] + 2, rooms.texture.origin_xy[1] + rooms.texture.height_m + 2] : [-60, 40]
  return <group>
    {rooms && <Suspense fallback={null}><RoomFloor rooms={rooms} base={floor.base ?? '/data/MGeorge_nav'} onClick={pointPicker(onPickPoint, floor.floor_number)} /></Suspense>}
    {USE_IFC && floor.ifc_model
      ? <Suspense fallback={null}><IfcModel url={`${floor.base}/${floor.ifc_model}`} /></Suspense>
      : <>
        <WallMeshes segments={walls.segments.wall} color={WALL_COLOUR} height={wallHeight} thickness={0.14} />
        <WallMeshes segments={walls.segments.window} color={WINDOW_COLOUR} height={wallHeight} thickness={0.08} opacity={0.55} />
      </>}
    <WallMeshes segments={walls.segments.stair} color={STAIR_COLOUR} height={0.3} thickness={0.06} />
    <Suspense fallback={null}>
      {showTag && <Billboard position={xz(tag, 1.5)}>
        <Text font={LABEL_FONT} fontSize={2.2} color="#ffffff" outlineWidth={0.1} outlineColor={BACKGROUND} anchorX="left" anchorY="middle">{floor.name.toUpperCase()}</Text>
      </Billboard>}
      {showLabels && <RoomLabels destinations={graph.destinations} rooms={rooms} highlightId={highlightId} onPick={onPick} scale={labelScale} />}
    </Suspense>
  </group>
}

function DisplayOnlyFloor({ floor, wallHeight }) {
  const geometry = useMemo(() => {
    const [first, ...rest] = floor.slab_polygon
    const shape = new THREE.Shape()
    shape.moveTo(first[0], first[1])
    rest.forEach(([x, y]) => shape.lineTo(x, y))
    shape.closePath()
    return new THREE.ExtrudeGeometry(shape, { depth: 0.12, bevelEnabled: false })
  }, [floor.slab_polygon])
  const tagPoint = floor.slab_polygon.reduce((best, point) => [Math.min(best[0], point[0]), Math.max(best[1], point[1])], [Infinity, -Infinity])
  return <group>
    <mesh geometry={geometry} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]}>
      <meshStandardMaterial color="#D9D9D9" roughness={1} side={THREE.DoubleSide} />
    </mesh>
    <WallMeshes segments={floor.segments} color={WALL_COLOUR} height={wallHeight} thickness={0.14} />
    <Suspense fallback={null}>
      {floor.labels.map((place) => <Billboard key={place.id} position={xz(place.xy, LABEL_HEIGHT)}>
        <Text font={LABEL_FONT} fontSize={0.62} color="#DEE2E6" outlineWidth={0.06} outlineColor={BACKGROUND}
          maxWidth={7} textAlign="center" anchorX="center" anchorY="middle">{place.name}</Text>
      </Billboard>)}
      <Billboard position={[tagPoint[0] + 2, 1.5, -tagPoint[1] - 2]}>
        <Text font={LABEL_FONT} fontSize={2.0} color="#ffffff" outlineWidth={0.1} outlineColor={BACKGROUND} anchorX="left" anchorY="middle">
          {`${floor.name.toUpperCase()} (RAMANUJAN)`}
        </Text>
      </Billboard>
    </Suspense>
  </group>
}

// Always drawn on top so walls never hide the user's position or direction.
const onTop = { depthTest: false, depthWrite: false, transparent: true }

const PERSON_SCALE = 3.2 // about twice life size so the walker reads at whole-route zoom
const FOLLOW_PERSON_SCALE = 1.8 // closer in, while following one step
const STRIDE_M = 1.4 // one full walk cycle, in scene metres
const SKIN = '#c68863'
const TROUSERS = '#1f2937'

function Limb({ limbRef, at, length, radius, color, order }) {
  // Pivot at the joint (hip or shoulder); the limb hangs down from it.
  return <group ref={limbRef} position={at}>
    <mesh position={[0, -length / 2, 0]} renderOrder={order}>
      <capsuleGeometry args={[radius, length - 2 * radius, 4, 10]} />
      <meshStandardMaterial color={color} roughness={0.7} {...onTop} />
    </mesh>
  </group>
}

/** Simple walking figure, facing -Z; `limbRef(name)` hands each limb group to the owner. */
function WalkingPerson({ personRef, limbRef, scale = PERSON_SCALE }) {
  return <group ref={personRef}>
    <group scale={scale}>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]} renderOrder={20}>
        <circleGeometry args={[0.45, 32]} />
        <meshBasicMaterial color="#000000" {...onTop} opacity={0.35} />
      </mesh>
      <Limb limbRef={limbRef("leftLeg")} at={[-0.11, 0.9, 0]} length={0.86} radius={0.075} color={TROUSERS} order={21} />
      <Limb limbRef={limbRef("rightLeg")} at={[0.11, 0.9, 0]} length={0.86} radius={0.075} color={TROUSERS} order={21} />
      <mesh position={[0, 1.22, 0]} renderOrder={22}>
        <capsuleGeometry args={[0.17, 0.42, 4, 12]} />
        <meshStandardMaterial color={NAV_BLUE} roughness={0.6} {...onTop} />
      </mesh>
      <Limb limbRef={limbRef("leftArm")} at={[-0.26, 1.48, 0]} length={0.66} radius={0.06} color={NAV_BLUE_EDGE} order={23} />
      <Limb limbRef={limbRef("rightArm")} at={[0.26, 1.48, 0]} length={0.66} radius={0.06} color={NAV_BLUE_EDGE} order={23} />
      <mesh position={[0, 1.72, 0]} renderOrder={24}>
        <sphereGeometry args={[0.14, 20, 20]} />
        <meshStandardMaterial color={SKIN} roughness={0.8} {...onTop} />
      </mesh>
    </group>
  </group>
}

/** Route through the stacked floors with a person walking it; `points` are 3D scene points. */
function WalkingRoute({ points, personScale, colour = NAV_BLUE, edgeColour = NAV_BLUE_EDGE, travelledRef = null }) {
  const walkedRef = useRef()
  const personRef = useRef()
  const limbs = useRef({})
  const limbRef = useCallback((name) => (node) => { limbs.current[name] = node }, [])
  const heading = useRef(0)
  const cumulative = useMemo(() => cumulativeLengths(points), [points])
  // Three copies stacked a few cm apart so the layers never z-fight.
  const { edge, main, walked } = useMemo(() => {
    const raised = (lift) => points.map(([x, y, z]) => [x, y + lift, z])
    return { edge: raised(0), main: raised(0.02), walked: raised(0.04) }
  }, [points])
  useFrame(({ clock }) => {
    // During a flythrough the walker keeps pace with the camera instead of the looping preview.
    const flown = travelledRef?.current
    const progress = routeProgress(points, cumulative, flown == null ? clock.getElapsedTime() : flown / NAV_SPEED_MPS)
    // The grey line is one dash as long as the distance walked, then a gap.
    const material = walkedRef.current?.material
    if (material) {
      material.dashSize = Math.max(progress.travelled, 0.001)
      material.gapSize = progress.total + 1
    }
    if (!personRef.current) return
    const [dx, dy, dz] = progress.delta
    const horizontal = Math.hypot(dx, dz)
    // Riding a lift is straight up: keep facing the way we were walking.
    if (horizontal > 0.05) heading.current = Math.atan2(-dx, -dz)
    personRef.current.position.set(progress.point[0], progress.point[1], progress.point[2])
    personRef.current.rotation.y = heading.current
    // Swing arms and legs while walking (not in a lift, not once arrived).
    const walking = progress.travelled < progress.total && horizontal > Math.abs(dy) * 0.2
    const swing = walking ? Math.sin((progress.travelled / STRIDE_M) * 2 * Math.PI) * 0.6 : 0
    const { leftLeg, rightLeg, leftArm, rightArm } = limbs.current
    if (leftLeg && rightLeg && leftArm && rightArm) {
      leftLeg.rotation.x = swing
      rightLeg.rotation.x = -swing
      leftArm.rotation.x = -swing * 0.8
      rightArm.rotation.x = swing * 0.8
    }
  })
  return <>
    {/* Drawn over everything so floors above never hide the way. */}
    <Line points={edge} color={edgeColour} lineWidth={14} depthTest={false} transparent renderOrder={10} />
    <Line points={main} color={colour} lineWidth={8} depthTest={false} transparent renderOrder={11} />
    <Line ref={walkedRef} points={walked} color={NAV_WALKED} lineWidth={8} dashed dashSize={0.001} gapSize={1e6} depthTest={false} transparent renderOrder={12} />
    <WalkingPerson personRef={personRef} limbRef={limbRef} scale={personScale} />
  </>
}

/** The whole route, faint, under the step being walked (follow mode). */
function RouteOutline({ legs, colour = NAV_BLUE }) {
  return legs.map((points, index) => <Line key={index} points={points} color={colour} lineWidth={5} opacity={0.4} depthTest={false} transparent renderOrder={9} />)
}

/**
 * Follow mode: glide the camera to just behind the start of the current step,
 * looking along it, the way a phone map follows the walker. Moves for about a
 * second after each step change, then leaves the camera to the visitor.
 */
function FollowCamera({ points }) {
  const camera = useThree((state) => state.camera)
  const controls = useThree((state) => state.controls)
  const goal = useMemo(() => {
    const [sx, sy, sz] = points[0]
    const [ex, ey, ez] = points.at(-1)
    const length = Math.hypot(ex - sx, ez - sz)
    // Facing north (-z) when the step goes nowhere sideways (stairs, a lift, the last step).
    const [dx, dz] = length > 0.5 ? [(ex - sx) / length, (ez - sz) / length] : [0, -1]
    const back = Math.max(24, length * 0.75)
    return {
      target: new THREE.Vector3((sx + ex) / 2, (sy + ey) / 2, (sz + ez) / 2),
      position: new THREE.Vector3(sx - dx * back, Math.max(sy, ey) + back * 1.1, sz - dz * back),
    }
  }, [points])
  const remaining = useRef(0)
  useEffect(() => {
    remaining.current = 1.2
  }, [goal])
  useFrame((_, delta) => {
    if (remaining.current <= 0 || !controls) return
    remaining.current -= delta
    const k = 1 - Math.exp(-delta * 5)
    camera.position.lerp(goal.position, k)
    controls.target.lerp(goal.target, k)
    controls.update()
  })
  return null
}

/**
 * Closed places (applyClosures): a pulsing red fence around each, with "Closed"
 * above it, on the floors in view. `visible(floor)` says whether a floor is drawn.
 */
function ClosureMarks({ closures, visible, levelY, ground }) {
  const fences = useRef([])
  const marks = closures.flatMap((closure) => closure.marks.filter((mark) => visible(mark.floor)).map((mark) => ({ ...mark, id: `${closure.id}-${mark.floor}` })))
  useFrame(({ clock }) => {
    const pulse = 0.5 + 0.5 * Math.sin(clock.getElapsedTime() * 4)
    for (const mesh of fences.current) if (mesh) mesh.material.opacity = 0.3 + 0.4 * pulse
  })
  return marks.map((mark, index) => <group key={mark.id} position={xz(mark.xy, levelY(mark.floor) + (mark.floor === 'site' ? ground(mark.xy) : 0))}>
    <mesh ref={(node) => { fences.current[index] = node }} position={[0, 1.3, 0]} renderOrder={13}>
      <cylinderGeometry args={[mark.radius, mark.radius, 2.6, 40, 1, true]} />
      <meshBasicMaterial color={CLOSED_RED} transparent opacity={0.5} side={THREE.DoubleSide} depthWrite={false} />
    </mesh>
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.3, 0]} renderOrder={13}>
      <circleGeometry args={[mark.radius, 40]} />
      <meshBasicMaterial color={CLOSED_RED} transparent opacity={0.3} depthWrite={false} />
    </mesh>
    <Billboard position={[0, 4, 0]}>
      <Text font={LABEL_FONT} fontSize={1.4} color="#ffffff" outlineWidth={0.1} outlineColor="#7F1D1D" anchorX="center" anchorY="middle">Closed</Text>
    </Billboard>
  </group>)
}

const FLY_SECONDS = 18 // the whole route takes about this long...
const FLY_SPEED_MPS = { min: 5, max: 12 } // ...within these speeds
const CHASE_BACK_M = 11
const CHASE_UP_M = 7
const LOOK_AHEAD_M = 8
const FLY_PERSON_SCALE = 1.3 // near life size, so the walker does not fill the view up close

/**
 * Route flythrough: the camera follows just behind and above the walker along
 * the whole route (turns, stairs and lifts, the bridge), then returns to where
 * it was and calls `onEnd`. The orbit controls are switched off meanwhile (see `enabled` below).
 */
function Flythrough({ points, travelledRef, onEnd }) {
  const camera = useThree((state) => state.camera)
  const controls = useThree((state) => state.controls)
  const cumulative = useMemo(() => cumulativeLengths(points), [points])
  const run = useRef(null)
  const ended = useRef(onEnd)
  useEffect(() => {
    ended.current = onEnd
  })
  useEffect(() => {
    if (!controls) return undefined
    run.current = { travelled: 0, phase: 'fly', clock: 0, direction: new THREE.Vector3(0, 0, -1), saved: { position: camera.position.clone(), target: controls.target.clone() } }
    return () => {
      travelledRef.current = null
    }
  }, [camera, controls, travelledRef])
  useFrame((_, delta) => {
    const state = run.current
    if (!state || !controls) return
    const total = cumulative.at(-1)
    const k = 1 - Math.exp(-delta * 4)
    if (state.phase === 'fly') {
      const speed = Math.min(FLY_SPEED_MPS.max, Math.max(FLY_SPEED_MPS.min, total / FLY_SECONDS))
      state.travelled = Math.min(total, state.travelled + speed * delta)
      travelledRef.current = state.travelled
      const here = new THREE.Vector3(...pointAlong(points, cumulative, state.travelled))
      const ahead = new THREE.Vector3(...pointAlong(points, cumulative, state.travelled + LOOK_AHEAD_M))
      // Facing the way the route goes; kept while riding a lift or on the stairs (straight up or down).
      const flat = new THREE.Vector3(ahead.x - here.x, 0, ahead.z - here.z)
      if (flat.length() > 0.5) state.direction.lerp(flat.normalize(), k * 1.5).normalize()
      const position = here.clone().addScaledVector(state.direction, -CHASE_BACK_M).add(new THREE.Vector3(0, CHASE_UP_M, 0))
      const target = here.clone().addScaledVector(state.direction, LOOK_AHEAD_M).add(new THREE.Vector3(0, 0.5, 0))
      camera.position.lerp(position, k)
      controls.target.lerp(target, k)
      camera.lookAt(controls.target)
      if (state.travelled >= total) state.phase = 'arrived'
    } else {
      state.clock += delta
      // A moment at the destination, then back to the overview.
      if (state.phase === 'arrived' && state.clock > 1.5) { state.phase = 'return'; state.clock = 0 }
      if (state.phase === 'return') {
        camera.position.lerp(state.saved.position, k)
        controls.target.lerp(state.saved.target, k)
        camera.lookAt(controls.target)
        if (state.clock > 1.4) {
          run.current = null
          travelledRef.current = null
          controls.update()
          ended.current?.()
        }
      }
    }
  })
  return null
}

// Whole-campus view: a hazy tropical sky, and the same haze over the distance,
// so the campus sits in a landscape instead of floating on a board.
const HAZE = '#C9D9E3'
const SKY_TOP = '#5B8FC7'
const NIGHT_HAZE = '#1A2230'
const NIGHT_SKY_TOP = '#060B16'

/** A sky dome fading from haze at the horizon to blue (or, at night, near black) overhead; not fogged. */
function SkyDome({ night = false }) {
  const geometry = useMemo(() => {
    const sphere = new THREE.SphereGeometry(9000, 32, 16)
    const haze = new THREE.Color(night ? NIGHT_HAZE : HAZE)
    const top = new THREE.Color(night ? NIGHT_SKY_TOP : SKY_TOP)
    const colours = []
    const position = sphere.attributes.position
    for (let i = 0; i < position.count; i += 1) {
      const up = Math.max(0, position.getY(i) / 9000)
      const colour = haze.clone().lerp(top, Math.pow(up, 0.6))
      colours.push(colour.r, colour.g, colour.b)
    }
    sphere.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3))
    return sphere
  }, [night])
  return <mesh geometry={geometry} renderOrder={-1}>
    <meshBasicMaterial vertexColors side={THREE.BackSide} fog={false} depthWrite={false} />
  </mesh>
}

/** The haze, kept just beyond the campus however far the visitor zooms out. */
function CampusHaze({ span, colour = HAZE }) {
  const fog = useRef()
  const controls = useThree((state) => state.controls)
  useFrame(({ camera }) => {
    if (!fog.current || !controls) return
    const distance = camera.position.distanceTo(controls.target)
    fog.current.near = distance + span * 0.45
    fog.current.far = distance + span * 2.2
  })
  return <fog ref={fog} attach="fog" args={[colour, span * 1.5, span * 3]} />
}

/**
 * Street lamps along the campus paths (campusLamps.js): posts by day, glowing
 * heads at night. Two instanced meshes for all of them.
 */
function StreetLamps({ graph, ground, night }) {
  const spots = useMemo(() => lampSpots(graph), [graph])
  const poles = useRef()
  const heads = useRef()
  useEffect(() => {
    const matrix = new THREE.Matrix4()
    spots.forEach(([x, y], index) => {
      const base = ground([x, y])
      poles.current.setMatrixAt(index, matrix.makeTranslation(x, base + 2.6, -y))
      heads.current.setMatrixAt(index, matrix.makeTranslation(x, base + 5.25, -y))
    })
    for (const mesh of [poles.current, heads.current]) {
      mesh.instanceMatrix.needsUpdate = true
      mesh.computeBoundingSphere()
    }
  }, [spots, ground])
  return <group>
    <instancedMesh ref={poles} args={[undefined, undefined, spots.length]}>
      <cylinderGeometry args={[0.07, 0.1, 5.2, 6]} />
      <meshStandardMaterial color="#4A4F57" metalness={0.5} roughness={0.5} />
    </instancedMesh>
    <instancedMesh ref={heads} args={[undefined, undefined, spots.length]}>
      <boxGeometry args={[0.55, 0.18, 0.32]} />
      <meshStandardMaterial color={night ? '#FFE2B0' : '#C9CDD2'} emissive={night ? '#FFC277' : '#000000'} emissiveIntensity={night ? 1.6 : 0} />
    </instancedMesh>
  </group>
}

/** Campus paths as a texture: walkable cells light grey on a green ground. */
/** Campus places outside: a marker post and a name, standing on the ground (`ground(xy)` = its height). */
function SiteGround({ site, onPick, ground, labelSize = 2.4, labelLift = 0, hidden = new Set() }) {
  return <Suspense fallback={null}>
    {site.graph.destinations.filter((place) => !hidden.has(place.name)).map((place) => <group key={place.id} position={[0, ground(place.xy), 0]}>
      <mesh position={xz(place.xy, 1.5)}><cylinderGeometry args={[0.8, 0.8, 3, 16]} /><meshStandardMaterial color="#F6D878" /></mesh>
      <Billboard position={xz(place.xy, 4 + labelSize * 1.5 + labelLift)}>
        <Text font={LABEL_FONT} fontSize={labelSize} color="#ffffff" outlineWidth={labelSize * 0.06} outlineColor={BACKGROUND} maxWidth={labelSize * 12} textAlign="center" anchorX="center" anchorY="middle"
          onClick={onPick ? (event) => { event.stopPropagation(); onPick({ ...place, floor: 'site', floorName: 'Outside (campus)' }) } : undefined}>
          {/* Short form on the map: "Basketball Court", not the full arena name. */}
          {place.name.replace(/\s*\(.*\)$/, '')}
        </Text>
      </Billboard>
    </group>)}
  </Suspense>
}

function LocationDot({ position }) {
  const haloRef = useRef()
  useFrame(({ clock }) => {
    if (!haloRef.current) return
    const phase = (clock.getElapsedTime() % 2) / 2
    haloRef.current.scale.setScalar(1 + phase * 1.6)
    haloRef.current.material.opacity = 0.35 * (1 - phase)
  })
  return <group position={position} rotation={[-Math.PI / 2, 0, 0]} scale={1.5}>
    <mesh ref={haloRef} renderOrder={17}><circleGeometry args={[1.2, 40]} /><meshBasicMaterial color={NAV_BLUE} {...onTop} opacity={0.35} /></mesh>
    <mesh renderOrder={18}><circleGeometry args={[0.95, 40]} /><meshBasicMaterial color="#ffffff" {...onTop} /></mesh>
    <mesh renderOrder={19}><circleGeometry args={[0.72, 40]} /><meshBasicMaterial color={NAV_BLUE} {...onTop} /></mesh>
  </group>
}

export function MapPinIcon({ size = 44 }) {
  return <svg width={size} height={size * 1.36} viewBox="0 0 44 60" aria-hidden="true" style={{ filter: 'drop-shadow(0 2px 3px rgba(0,0,0,.45))' }}>
    <path d="M22 59C22 59 3 34.5 3 21.5a19 19 0 0 1 38 0C41 34.5 22 59 22 59Z" fill="#EA4335" stroke="#B31412" strokeWidth="2" />
    <circle cx="22" cy="21.5" r="7.5" fill="#B31412" />
  </svg>
}

/** Zoom buttons outside the canvas: each new `command` ({ kind: 'in' | 'out' }) moves the camera once. */
function ZoomCommands({ command }) {
  const camera = useThree((state) => state.camera)
  const controls = useThree((state) => state.controls)
  useEffect(() => {
    if (!command || !controls) return
    const factor = command.kind === 'in' ? 0.7 : 1.4
    camera.position.sub(controls.target).multiplyScalar(factor).add(controls.target)
    controls.update() // also clamps to the min/max distance
  }, [command, camera, controls])
  return null
}

// The framing below is tuned for a landscape view about this wide.
const DESIGN_ASPECT = 1.6

/**
 * On narrower screens (phones in portrait) move the camera back along its
 * view line so the whole width of the framed area still fits. Runs once on
 * mount so it never fights the visitor's own zooming.
 */
function FitToScreen({ centre, width, depth }) {
  const { camera, size } = useThree()
  useEffect(() => {
    const aspect = size.width / size.height
    if (aspect >= DESIGN_ASPECT) return
    const designed = Math.max(width, depth * DESIGN_ASPECT)
    const factor = Math.min(3, Math.max(width * DESIGN_ASPECT / aspect, depth * DESIGN_ASPECT) / designed)
    const target = new THREE.Vector3(...centre)
    camera.position.sub(target).multiplyScalar(factor).add(target)
    camera.updateProjectionMatrix()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return null
}

/**
 * 3D model of the M. George Block. Shows `floors` (floor numbers) stacked;
 * room labels on `labelFloors`. Pass `route` and `destination` to draw a
 * kiosk route through the floors, `onPick` to make labels tappable, and
 * `focus` ({ minX, maxX, minY, maxY } in metres) to frame the camera.
 * `follow` ([{ floor, xy }], from stepStretch) turns on follow mode: the
 * walker walks only that stretch and the camera follows it.
 * `onPickPoint(floor, [x, y])` reports taps on a floor or the campus ground;
 * `zoom` ({ kind: 'in' | 'out' }, a new object per press) zooms the camera.
 * `massing` draws the campus overview: every building as solid storeys at
 * real height (pass no `floors`); `onPickBuilding(name)` reports a tap on one.
 * `live` ({ floor, xy, accuracy } in metres) draws the visitor's tracked position
 * on that floor or, with floor 'site', outside.
 * `floorGap` sets the vertical spacing between the displayed floor slabs;
 * `frontView` starts the camera in a near-front elevation view.
 * `flythrough` (a new object per press) flies the camera along the whole route,
 * calling `onFlythroughEnd` when back. `sunAt` ('HH:MM') lights the campus view for that time of day. An evacuation route (route.evacuate) is
 * drawn green; closures in the model (applyClosures) are drawn as red fences.
 */
export default function MGeorgeBuilding3D({ model, floors, labelFloors = floors, route = null, destination = null, onPick = null, onPickPoint = null, focus = null, showSite = false, follow = null, zoom = null, massing = false, onPickBuilding = null, live = null, flythrough = null, onFlythroughEnd = null, sunAt = null, floorGap = FLOOR_GAP, frontView = false }) {
  // Floors of both buildings, stacked by height: Ramanujan stands lower, so its
  // Second Floor ('R2', stack_level 3) is level with M. George's Third Floor
  // and the bridge between them is flat.
  const siteLevel = model.site?.level_floor ?? model.kiosk.floor
  const storey = useCallback((floor) => (floor === 'site' ? siteLevel : model.byFloor.get(floor)?.stack_level
    ?? model.displayFloors?.find((item) => item.floor_number === floor)?.stack_level
    ?? levelOfFloor(floor)), [model, siteLevel])
  const shown = useMemo(() => [...floors].sort((a, b) => storey(a) - storey(b)), [floors, storey])
  const levels = useMemo(() => [...new Set(shown.map(storey))], [shown, storey])
  const levelY = useCallback((floor) => Math.max(0, levels.indexOf(storey(floor))) * floorGap, [levels, storey, floorGap])
  const usedShafts = useMemo(() => new Set((route?.transitions ?? []).map((item) => item.shaft).filter(Boolean)), [route])
  const { kiosk } = model
  const area = focus || (() => {
    const textures = shown.map((n) => (model.byFloor.get(n) ?? model.displayFloors?.find((item) => item.floor_number === n))?.rooms?.texture).filter(Boolean)
    if (!textures.length) return { minX: -60, maxX: 70, minY: -20, maxY: 40 }
    return {
      minX: Math.min(...textures.map((t) => t.origin_xy[0])), maxX: Math.max(...textures.map((t) => t.origin_xy[0] + t.width_m)),
      minY: Math.min(...textures.map((t) => t.origin_xy[1])), maxY: Math.max(...textures.map((t) => t.origin_xy[1] + t.height_m)),
    }
  })()
  const height = Math.max(0, levels.length - 1) * floorGap
  const centre = [(area.minX + area.maxX) / 2, height / 2, -(area.minY + area.maxY) / 2]
  const span = Math.max(area.maxX - area.minX, (area.maxY - area.minY) * 1.6) + height * 0.8
  const wallHeight = route ? ROUTE_WALL_HEIGHT : WALL_HEIGHT
  // Height of the campus ground outside (0 = the main entrance) once the terrain is measured.
  const ground = useCallback((xy) => terrainHeight(model.terrain, xy), [model.terrain])
  const lift = useCallback((floor, [x, y]) => [x, Math.max(0, levels.indexOf(storey(floor))) * floorGap + 0.2 + (floor === 'site' ? ground([x, y]) : 0), -y], [levels, storey, floorGap, ground])
  const routePoints = useMemo(() => route && !follow
    ? route.legs.flatMap((leg) => leg.points.map((point) => lift(leg.floor, point)))
    : null, [route, follow, lift])
  // Follow mode: the legs on the floors in view, and the stretch being walked.
  const outline = useMemo(() => route && follow
    ? route.legs.filter((leg) => shown.includes(leg.floor) || (leg.floor === 'site' && showSite)).map((leg) => leg.points.map((point) => lift(leg.floor, point)))
    : null, [route, follow, shown, showSite, lift])
  const stretch = useMemo(() => {
    if (!follow) return null
    const points = follow.map(({ floor, xy }) => lift(floor, xy))
    // A single point (the last step) still needs two for the walker to stand on.
    return points.length > 1 ? points : [points[0], points[0]]
  }, [follow, lift])
  const pin = destination ? destination.entrance_xy || destination.xy : null
  // Whole-campus view: what CampusGround needs for shadows (kept stable so the ground is painted once).
  // The real sun over MITS right now (or `?sun=HH:MM`), set once when the view opens.
  // `sunAt` ('HH:MM', Indian time) picks the time of day; else now, or ?sun= in the address.
  const sun = useMemo(() => sceneSun(model.osm?.geo, sunAt ? sunMoment(`?sun=${sunAt}`) : sunMoment()), [model.osm, sunAt])
  const campusSun = sun.offset
  // After sunset: a night sky, moonlight, lit windows and street lamps (campus view only).
  const night = massing && sun.night
  const campusSurroundings = useMemo(() => (massing ? { massing: model.massing, siteLevel, sun: campusSun, night } : null), [massing, model.massing, siteLevel, campusSun, night])
  // How far along the route the flythrough is (null when not flying).
  const flown = useRef(null)
  // Campus labels for buildings that are drawn in full (Ramanujan) would only duplicate them.
  const hiddenSiteLabels = useMemo(() => new Set(model.floors.filter((floor) => floor.graph.building !== 'M. George Block').map((floor) => floor.graph.building)), [model])
  // Whole building: an angled overview like the Ramanujan viewer. Route: straight on, centred.
  // The campus overview looks down more steeply so the paths fill the view.
  // A plan much deeper than wide (Ramanujan Block runs north-south) is viewed from the east instead.
  const deep = !route && !showSite && area.maxY - area.minY > (area.maxX - area.minX) * 1.3
  const camera = route
    ? frontView
      ? [centre[0], centre[1] + span * 0.16, centre[2] + span * 1.55]
      : [centre[0], centre[1] + span * 0.62, centre[2] + span * 0.72]
    : massing
      ? [centre[0], centre[1] + span * 0.36, centre[2] + span * 0.48]
      : showSite
        ? [centre[0], centre[1] + span * 0.5, centre[2] + span * 0.3]
        : deep
          ? [centre[0] + span * 0.42, centre[1] + span * 0.42, centre[2]]
          : [centre[0], centre[1] + span * 0.42, centre[2] + span * 0.55]

  // Credits for the outdoor data, wherever the campus ground is drawn.
  const credits = showSite ? [model.osm?.attribution, model.terrain?.attribution].filter(Boolean).join(' · ') : ''
  return <div className="relative h-full w-full"><Canvas camera={{ position: camera, fov: 50, ...(massing ? { near: 1, far: 20000 } : {}) }} gl={{ antialias: true }}>
    <color attach="background" args={[massing ? (night ? NIGHT_HAZE : HAZE) : BACKGROUND]} />
    {massing && <>
      <CampusHaze span={span} colour={night ? NIGHT_HAZE : HAZE} />
      <SkyDome night={night} />
    </>}
    <ambientLight intensity={night ? 0.32 : 0.9} color={night ? '#8EA2C8' : '#ffffff'} />
    {night
      ? <directionalLight position={[centre[0] - 40, 90, centre[2] - 30]} intensity={0.35} color="#AFC3EE" />
      : massing
      ? <directionalLight position={[centre[0] + campusSun[0], campusSun[1], centre[2] + campusSun[2]]} intensity={1.35} />
      : <directionalLight position={[centre[0] + 20, 80, centre[2] + 30]} intensity={1.25} />}
    {!showSite && <gridHelper args={[180, 90, '#3b3b44', '#2c2c33']} position={[centre[0], -0.3, centre[2]]} />}
    {showSite && model.site && <group position={[0, levelY(siteLevel), 0]}>
      <CampusGround site={model.site} osm={model.osm} terrain={model.terrain} onClick={pointPicker(onPickPoint, 'site')}
        surroundings={massing ? campusSurroundings : null} />
      <SiteGround site={model.site} onPick={onPick} ground={ground} labelSize={route ? 2.4 : massing ? 3.4 : 6} labelLift={massing ? 8 : 0} hidden={hiddenSiteLabels} />
    </group>}

    {shown.map((number) => {
      const floor = model.byFloor.get(number)
      const displayFloor = model.displayFloors?.find((item) => item.floor_number === number)
      return <group key={number} position={[0, levelY(number), 0]}>
        {displayFloor
          ? <DisplayOnlyFloor floor={displayFloor} wallHeight={wallHeight} />
          : floor && <FloorModel floor={floor} wallHeight={wallHeight} showLabels={labelFloors.includes(number)}
            highlightId={destination?.floor === number ? destination.id : null} onPick={onPick} onPickPoint={onPickPoint} labelScale={route ? 1 : 1.6} />}
      </group>
    })}
    {massing && model.massing && <CampusBlocks massing={model.massing} siteLevel={siteLevel} bridges={model.bridges} onPickBuilding={onPickBuilding} night={night} />}
    {massing && model.site && <group position={[0, levelY(siteLevel), 0]}><StreetLamps graph={model.site.graph} ground={ground} night={night} /></group>}
    {massing && model.osm && <CampusOsmLayer osm={model.osm} ground={ground} night={night}
      onPickPlace={onPick ? (id) => { const place = model.destinations.find((item) => item.id === id); if (place) onPick(place) } : null} />}

    {shown.length > 1 && <VerticalCores model={model} floors={shown} levelY={levelY} highlight={usedShafts} />}

    {(model.bridges ?? []).filter((link) => shown.includes(link.from_floor) && shown.includes(link.to_floor)).map((link) =>
      <group key={link.from} position={[0, levelY(link.from_floor), 0]}><BridgeDeck link={link} /></group>)}

    {(shown.includes(kiosk.floor) || massing) && <>
      <LocationDot position={xz(kiosk.xy, levelY(kiosk.floor) + 0.4)} />
      <Html position={xz(kiosk.xy, levelY(kiosk.floor) + 0.4)} center zIndexRange={[20, 0]}>
        <div className="mt-12 whitespace-nowrap rounded-full bg-white px-3 py-1 text-sm font-bold text-[#1A57B8] shadow-md">You are here</div>
      </Html>
    </>}

    {live && (live.floor === 'site' ? showSite : shown.includes(live.floor)) && <>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={xz(live.xy, levelY(live.floor === 'site' ? siteLevel : live.floor) + 0.3 + (live.floor === 'site' ? ground(live.xy) : 0))} renderOrder={16}>
        <circleGeometry args={[Math.max(2, live.accuracy), 48]} />
        <meshBasicMaterial color={NAV_BLUE} {...onTop} opacity={0.14} />
      </mesh>
      <LocationDot position={xz(live.xy, levelY(live.floor === 'site' ? siteLevel : live.floor) + 0.5 + (live.floor === 'site' ? ground(live.xy) : 0))} />
    </>}
    {model.closures?.length > 0 && <ClosureMarks closures={model.closures} levelY={levelY} ground={ground}
      visible={(floor) => (floor === 'site' ? showSite : shown.includes(floor))} />}
    {routePoints && routePoints.length > 1 && <WalkingRoute points={routePoints} travelledRef={flown} personScale={flythrough ? FLY_PERSON_SCALE : undefined}
      {...(route.evacuate ? { colour: EXIT_GREEN, edgeColour: EXIT_GREEN_EDGE } : {})} />}
    {routePoints && routePoints.length > 1 && flythrough && <Flythrough key={flythrough.id} points={routePoints} travelledRef={flown} onEnd={onFlythroughEnd} />}
    {outline && <RouteOutline legs={outline} colour={route.evacuate ? EXIT_GREEN : NAV_BLUE} />}
    {stretch && <WalkingRoute points={stretch} personScale={FOLLOW_PERSON_SCALE}
      {...(route?.evacuate ? { colour: EXIT_GREEN, edgeColour: EXIT_GREEN_EDGE } : {})} />}
    {stretch && <FollowCamera points={stretch} />}
    {pin && (shown.includes(destination.floor) || destination.floor === 'site') && <Html position={xz(pin, levelY(destination.floor) + 0.3 + (destination.floor === 'site' ? ground(pin) : 0))} center zIndexRange={[30, 0]}>
      {/* Lift the pin so its tip, not its middle, sits on the destination. */}
      <div style={{ transform: 'translateY(-50%)' }}><MapPinIcon /></div>
    </Html>}

    <ZoomCommands command={zoom} />
    <FitToScreen centre={centre} width={area.maxX - area.minX + height * 0.8} depth={area.maxY - area.minY} />
    <OrbitControls makeDefault enabled={!flythrough} target={centre} enableDamping maxPolarAngle={Math.PI / 2.1} minDistance={8} maxDistance={showSite ? 700 : 260} />
  </Canvas>
  {credits && <p className="pointer-events-none absolute bottom-1 right-1 rounded bg-white/85 px-2 py-0.5 text-[11px] text-slate-700">{credits}</p>}
  </div>
}
