import { useCallback, useEffect, useState } from 'react'
import { BrowserRouter, Routes, Route, useNavigate, useLocation } from 'react-router-dom'
import Header from './components/layout/Header'
import Home from './pages/Home'
import Assistant from './pages/Assistant'
import NavigationPage from './pages/Navigation'
import MobileRoute from './pages/MobileRoute'
import Placements from './pages/Placements'
import Admissions from './pages/Admissions'
import Departments from './pages/Departments'
import PhoneRoute from './pages/PhoneRoute'
import StaffClosures from './pages/StaffClosures'
import SplashIntro from './components/SplashIntro'
import OfflineStatus from './components/OfflineStatus'

function AppShell() {
  const navigate = useNavigate()
  const location = useLocation()
  const [activeTab, setActiveTab] = useState('Home')
  const [showSplash, setShowSplash] = useState(() => location.pathname === '/')
  const finishSplash = useCallback(() => setShowSplash(false), [])

  useEffect(() => {
    if (location.pathname === '/') setActiveTab('Home')
    if (location.pathname === '/assistant') setActiveTab('Ask NAVIKA')
    if (location.pathname === '/navigation') setActiveTab('Navigation')
    if (location.pathname === '/about') setActiveTab('About')
  }, [location.pathname])

  const handleSelect = (label) => {
    if (label === 'Home') navigate('/')
    if (label === 'Ask NAVIKA') navigate('/assistant')
    if (label === 'Navigation') navigate('/navigation')
    if (label === 'About') navigate('/about')
  }

  if (location.pathname === '/mobile-route') return <MobileRoute />
  // QR hand-off from the kiosk: phone-only page, no header or other tabs.
  if (location.pathname === '/route') return <PhoneRoute />
  // Staff: closed corridors, stairs and lifts, and the emergency switch.
  if (location.pathname === '/staff/closures') return <StaffClosures />

  return (
    <div className="min-h-screen bg-cream-50 text-ink-900">
      <OfflineStatus />
      <Header activeTab={activeTab} onSelect={handleSelect} />
      {/* The kiosk's navigation map uses the whole width of the wide screen. */}
      <main className={`mx-auto px-4 py-8 md:px-8 ${location.pathname === '/navigation' ? 'max-w-[1880px]' : 'max-w-7xl'}`}>
        <Routes>
          <Route path="/" element={<Home onNavigate={handleSelect} />} />
          <Route path="/assistant" element={<Assistant />} />
          <Route path="/navigation" element={<NavigationPage />} />
          <Route path="/mobile-route" element={<MobileRoute />} />
          <Route path="/placements" element={<Placements />} />
          <Route path="/admissions" element={<Admissions />} />
          <Route path="/departments" element={<Departments />} />
          <Route
            path="/about"
            element={
              <div className="rounded-2xl border-[3px] border-ink-900 bg-white p-8 text-slate-700 shadow-[6px_6px_0_0_#160f0f]">
                <h2 className="text-3xl font-black text-ink-900">About NAVIKA</h2>
                <p className="mt-4 max-w-2xl text-slate-600">
                  NAVIKA is a smart campus assistance and indoor navigation prototype built for a demo-ready college project. The current version uses a Phase-I demo map while keeping the data architecture ready for future campus-wide spatial datasets.
                </p>
              </div>
            }
          />
        </Routes>
      </main>
      {showSplash && location.pathname === '/' && <SplashIntro onFinish={finishSplash} />}
    </div>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <AppShell />
    </BrowserRouter>
  )
}
