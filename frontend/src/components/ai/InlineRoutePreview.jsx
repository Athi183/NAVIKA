import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ArrowRight, Map, Navigation } from 'lucide-react'
import MGeorgeBuilding3D from '../navigation/MGeorgeBuilding3D'
import InstructionLanguageToggle from '../navigation/InstructionLanguageToggle'
import { floorName, formatDuration, loadBuilding, routeFromKiosk, routeScene, routeSummary, SITE, stepStretch } from '../../services/mgeorgeRoute'
import { routeInstructionMalayalam } from '../../services/routeInstructions'

export default function InlineRoutePreview({ placeId, onOpenFullRoute }) {
  const [model, setModel] = useState(null)
  const [error, setError] = useState('')
  const [currentStep, setCurrentStep] = useState(0)
  const [mapMode, setMapMode] = useState('step')
  const [instructionLanguage, setInstructionLanguage] = useState('en')

  useEffect(() => {
    let active = true
    loadBuilding()
      .then((loaded) => { if (active) setModel(loaded) })
      .catch((reason) => { if (active) setError(reason.message || 'The campus map could not be loaded.') })
    return () => { active = false }
  }, [])

  const destination = useMemo(() => {
    if (!model) return null
    if (placeId !== 'nearest-toilet') return model.destinations.find((place) => place.id === placeId)

    return model.destinations
      .filter((place) => place.category === 'toilet')
      .map((place) => ({ place, route: routeFromKiosk(model, place) }))
      .filter(({ route }) => route)
      .sort((a, b) => a.route.durationS - b.route.durationS)[0]?.place ?? null
  }, [model, placeId])
  const route = useMemo(() => model && destination ? routeFromKiosk(model, destination) : null, [model, destination])
  const scene = useMemo(() => model && route && destination ? routeScene(model, route, destination) : null, [model, route, destination])
  const floorStack = useMemo(() => {
    if (!model || !scene) return []
    const elevation = (floor) => model.byFloor.get(floor)?.stack_level
      ?? model.displayFloors?.find((item) => item.floor_number === floor)?.stack_level
      ?? (typeof floor === 'number' ? floor : Number(String(floor).replace(/^R/, '')))
    return scene.floors.filter((floor) => floor !== SITE).sort((a, b) => elevation(b) - elevation(a))
  }, [model, scene])
  const activeStep = route?.steps[currentStep] ?? null
  const activeStretch = useMemo(() => route && activeStep ? stepStretch(route, currentStep) : null, [route, activeStep, currentStep])

  useEffect(() => {
    setCurrentStep(0)
    setMapMode('step')
  }, [route])

  if (error) return <p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">The location matched, but the route map could not be loaded. Open Navigation to try the full map.</p>
  if (!model) return <p className="mt-3 rounded-xl bg-slate-100 p-3 text-sm text-slate-600">Loading the route…</p>
  if (!destination || !route || !scene) return <p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">No verified walking route is available for this destination yet.</p>

  return (
    <section className="mt-3 overflow-hidden rounded-2xl border border-slate-200 bg-white" aria-label={`Route to ${destination.name}`}>
      <div className="p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-bold text-slate-900">Route to {destination.name}</h3>
          <span className="text-xs font-semibold text-slate-500">{floorName(destination.floor)} · {Math.round(route.distanceM)} m · {formatDuration(route.durationS)}</span>
        </div>
        <p className="mt-1 text-sm leading-5 text-slate-700">{routeSummary(route, destination)}</p>
      </div>
      {activeStep && <div className="border-y border-slate-200 bg-red-50 px-3 py-3" aria-live="polite">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1 text-xs font-bold uppercase tracking-wide text-slate-600"><Navigation className="h-4 w-4 text-brand-600" />Step {currentStep + 1} of {route.steps.length} · {floorName(activeStep.floor)}</span>
          <InstructionLanguageToggle language={instructionLanguage} onChange={setInstructionLanguage} />
        </div>
        <p className="mt-1 text-sm font-semibold leading-5 text-slate-900">{instructionLanguage === 'ml' ? routeInstructionMalayalam(activeStep.text) : activeStep.text}</p>
        <div className="mt-3 flex gap-2">
          <button type="button" disabled={currentStep === 0}
            onClick={() => { setCurrentStep((step) => Math.max(0, step - 1)); setMapMode('step') }}
            className="flex flex-1 items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 disabled:opacity-45">
            <ArrowLeft className="h-4 w-4" />Previous
          </button>
          <button type="button" disabled={currentStep === route.steps.length - 1}
            onClick={() => { setCurrentStep((step) => Math.min(route.steps.length - 1, step + 1)); setMapMode('step') }}
            className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-ink-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-45">
            Next step<ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>}
      <div className="relative h-56 border-y border-slate-200 bg-[#202025]">
        <MGeorgeBuilding3D
          key={mapMode}
          model={model}
          floors={scene.floors}
          labelFloors={destination.floor === SITE ? [] : [destination.floor]}
          route={route}
          destination={destination}
          showSite={scene.outside}
          focus={scene.focus}
          follow={mapMode === 'step' ? activeStretch : null}
          floorGap={14}
          frontView={mapMode === 'front'}
        />
        <div className="absolute right-2 top-2 z-10 max-h-[calc(100%-1rem)] overflow-y-auto rounded-lg border border-slate-300 bg-white/95 p-2 shadow-md" aria-label="Stacked floors on this route">
          <p className="mb-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">Floor stack</p>
          <ol className="space-y-1">
            {floorStack.map((floor) => <li key={floor} aria-current={activeStep?.floor === floor ? 'step' : undefined}
              className={`whitespace-nowrap rounded px-2 py-1 text-xs font-semibold ${activeStep?.floor === floor ? 'bg-brand-500 text-white' : route.floors.includes(floor) ? 'bg-blue-50 text-blue-900' : 'text-slate-500'}`}>
              {floorName(floor)}{activeStep?.floor === floor ? ' · current step' : ''}
            </li>)}
            {scene.outside && <li aria-current={activeStep?.floor === SITE ? 'step' : undefined}
              className={`whitespace-nowrap rounded px-2 py-1 text-xs font-semibold ${activeStep?.floor === SITE ? 'bg-brand-500 text-white' : route.floors.includes(SITE) ? 'bg-blue-50 text-blue-900' : 'text-slate-500'}`}>
              Outside{activeStep?.floor === SITE ? ' · current step' : ''}
            </li>}
          </ol>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <span className="text-xs text-slate-500">{mapMode === 'step' ? 'Map follows the current step' : mapMode === 'front' ? 'Front elevation of the floor stack' : 'Full route overview'}</span>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Route map view">
          {[['step', 'Follow step'], ['front', 'Front view'], ['overview', 'Full route']].map(([mode, label]) =>
            <button key={mode} type="button" aria-pressed={mapMode === mode} onClick={() => setMapMode(mode)}
              className={`flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-semibold ${mapMode === mode ? 'border-ink-900 bg-ink-900 text-white' : 'border-slate-300 text-slate-700 hover:bg-slate-50'}`}>
              {mode === 'overview' && <Map className="h-3.5 w-3.5" />}{label}
            </button>)}
        </div>
      </div>
      <details className="border-b border-slate-200 px-3 py-2">
        <summary className="cursor-pointer text-sm font-semibold text-slate-700">Show all directions</summary>
        <ol className="mt-2 max-h-36 list-decimal space-y-1 overflow-y-auto pl-5 text-sm text-slate-700">
          {route.steps.map((step, index) => <li key={`${index}-${step.floor}`}>{instructionLanguage === 'ml' ? routeInstructionMalayalam(step.text) : step.text}</li>)}
        </ol>
      </details>
      <button type="button" onClick={() => onOpenFullRoute?.(destination.id)} className="w-full px-3 py-2 text-left text-sm font-semibold text-brand-600 hover:bg-brand-50">
        Open full navigation view
      </button>
    </section>
  )
}
