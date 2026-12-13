import { useEffect } from 'react'
import { ArrowRight } from 'lucide-react'
import MuthootMark from './common/MuthootMark'
import './SplashIntro.css'

function WelcomeElephant({ side }) {
  return (
    <svg
      className={`splash-elephant splash-elephant--${side}`}
      viewBox="0 0 260 230"
      role="img"
      aria-label={`Red welcome elephant ${side === 'left' ? 'one' : 'two'}`}
    >
      <ellipse cx="132" cy="210" rx="90" ry="11" fill="#8d1918" opacity=".14" />
      <path d="M81 145c-19 3-34 17-34 37v16h30v-21h20" fill="#bf171b" stroke="#8e1015" strokeWidth="5" strokeLinejoin="round" />
      <path d="M144 153c-9 21-4 33 0 45h27v-25l-4-22M190 151c-5 20-2 34 5 47h26v-25l-13-25" fill="#d91c22" stroke="#8e1015" strokeWidth="5" strokeLinejoin="round" />
      <ellipse cx="132" cy="151" rx="79" ry="55" fill="#e31d24" stroke="#8e1015" strokeWidth="5" />
      <path d="M63 119c-21-24-19-57 3-70 24-14 50 4 50 31v40" fill="#e82c30" stroke="#8e1015" strokeWidth="5" />
      <path d="M75 116c-16-17-14-39 0-47 13-8 25 5 25 22-1 12-9 21-25 25" fill="#ff8f86" />
      <circle cx="144" cy="93" r="48" fill="#ef292e" stroke="#8e1015" strokeWidth="5" />
      <path d="M177 101c31-2 42-19 41-43-1-18 20-25 31-10 10 14 1 37-9 52-11 17-30 27-55 23" fill="none" stroke="#8e1015" strokeWidth="22" strokeLinecap="round" />
      <path d="M177 101c31-2 42-19 41-43-1-18 20-25 31-10 10 14 1 37-9 52-11 17-30 27-55 23" fill="none" stroke="#f2474b" strokeWidth="14" strokeLinecap="round" />
      <path d="M181 99c10-1 18-7 23-15" fill="none" stroke="#ffaaa0" strokeWidth="3" strokeLinecap="round" />
      <ellipse cx="157" cy="84" rx="5" ry="8" fill="#241616" />
      <circle cx="128" cy="108" r="9" fill="#ff8c86" opacity=".85" />
      <path d="M165 118c9 8 19 8 27 2" fill="none" stroke="#8e1015" strokeWidth="4" strokeLinecap="round" />
      <path d="M192 120c11-3 14 9 5 14l-12-4" fill="#fff3d7" stroke="#8e1015" strokeWidth="3" />
      <path d="M82 145c22 13 50 16 77 12" fill="none" stroke="#ff686b" strokeWidth="4" opacity=".65" />
      <path d="M96 190v14m34-10v11m49-18v17" stroke="#ffd8bd" strokeWidth="7" strokeLinecap="round" />
      <path d="M75 174c18 15 45 21 66 20v-31c-25-1-44-6-63-16z" fill="#fff1df" stroke="#a81c1e" strokeWidth="4" />
      <path d="M95 178l13-14 13 14-13 11z" fill="#d8151c" />
      <path d="M104 179v-9h8v9l-4-3z" fill="#fffaf5" />
      <path d="M128 38l-6-15m23 12 4-17m17 24 12-12" stroke="#e43438" strokeWidth="6" strokeLinecap="round" />
    </svg>
  )
}

function CampusSilhouette() {
  return (
    <svg className="splash-campus" viewBox="0 0 600 150" aria-hidden="true">
      <path d="M0 128h600v22H0z" fill="#f5c9a8" />
      <path d="M183 126V76h24V61h22V45h44V61h21v15h22v50z" fill="#e9a98c" opacity=".72" />
      <path d="M263 45V30h16v15m-84 31h121m-94-15h67M235 78v48m32-48v48m31-48v48" stroke="#fff1df" strokeWidth="5" opacity=".8" />
      <path d="M0 130c120-12 194-8 300-3s192 11 300-1v24H0z" fill="#d8151c" opacity=".15" />
    </svg>
  )
}

export default function SplashIntro({ onFinish }) {
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const timer = window.setTimeout(onFinish, reduced ? 1400 : 7800)
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.clearTimeout(timer)
      document.body.style.overflow = previousOverflow
    }
  }, [onFinish])

  return (
    <section className="splash-intro" aria-label="NAVIKA welcome animation">
      <div className="splash-intro__topline">
        <div className="splash-intro__brand">
          <span className="splash-intro__compass" aria-hidden="true">✦</span>
          <span><strong>NAVIKA</strong><small>SMART CAMPUS ASSISTANCE KIOSK</small></span>
        </div>
        <button type="button" className="splash-intro__skip" onClick={onFinish}>
          Skip intro <ArrowRight size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="splash-intro__scene">
        <div className="splash-intro__sunburst" aria-hidden="true" />
        <div className="splash-intro__cloud splash-intro__cloud--left" aria-hidden="true" />
        <div className="splash-intro__cloud splash-intro__cloud--right" aria-hidden="true" />
        <CampusSilhouette />
        <div className="splash-intro__rays" aria-hidden="true"><i /><i /><i /><i /><i /></div>
        <MuthootMark className="splash-intro__moving-mark" />
        <div className="splash-intro__hearts" aria-hidden="true">♥ <span>♥</span> ♥</div>
        <WelcomeElephant side="left" />
        <WelcomeElephant side="right" />
        <div className="splash-intro__caption">
          <span>WELCOME TO MITS</span>
          <strong>A warm welcome awaits you</strong>
        </div>
        <div className="splash-intro__ground" aria-hidden="true" />
      </div>

      <p className="splash-intro__footer">Your campus, a little easier to explore.</p>
    </section>
  )
}
