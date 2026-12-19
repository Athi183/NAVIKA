import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ArrowUp, BriefcaseBusiness, Building2, ChevronDown, GraduationCap, MapPinned, Users } from 'lucide-react'
import Button from '../components/common/Button'
import ChatMessage from '../components/ai/ChatMessage'
import FacultyFlashcard from '../components/ai/FacultyFlashcard'
import FacultySearch from '../components/ai/FacultySearch'
import SuggestedQuestions from '../components/ai/SuggestedQuestions'
import VoiceButton from '../components/ai/VoiceButton'
import { askNavika, getFacultyDirectory, voiceControls } from '../services/chatApi'
import { demoSuggestions } from '../data/demoChat'

// A stable id for the voice-response toggle (speakMessage below), since
// the flashcard isn't a chat message with its own id.
const FACULTY_CARD_ID = 'faculty-card'

// Faculty selected from the search dropdown are answered directly from
// the structured directory data (name/designation/department/interests
// parsed straight from the crawled staff pages -- see
// rag/faculty_directory.py), not by round-tripping through NAVIKA's own
// chat pipeline. That's deliberate, not just an optimization: this
// project has repeatedly hit Groq's rate limits, and a dropdown pick
// is exactly the kind of lookup that doesn't need an LLM call at all
// when the structured answer is already sitting in memory.
//
// Plain sentences, not markdown -- this only ever feeds speech (the
// flashcard itself renders the structured fields directly), so there's
// no markdown to strip and nothing for a filename-with-parentheses photo
// URL (see stripMarkdownForSpeech in chatApi.js) to leak into speech.
function facultySpeechText(person) {
  const parts = [`${person.name}.`, `${person.designation}, ${person.department}.`]
  if (person.location) parts.push(`Located at ${person.location}.`)
  if (person.interests.length > 0) parts.push(`Research interests: ${person.interests.join(', ')}.`)
  return parts.join(' ')
}

function resolveRoleIdentityQuestion(question, faculty) {
  const text = (question || '').toLowerCase()
  if (!/\b(?:who\s+(?:is|are)|who's|tell\s+me\s+about|name\s+of)\b/.test(text)) return null

  const asksVicePrincipal = /\bvice[-\s]+principal\b/.test(text)
  const asksPrincipal = !asksVicePrincipal && /\bprincipal\b/.test(text)
  if (!asksVicePrincipal && !asksPrincipal) return null

  const rolePattern = asksVicePrincipal ? /vice[-\s]+principal/i : /(?<!vice[-\s])\bprincipal\b/i
  const matches = faculty.filter((person) => rolePattern.test(person.designation || ''))
  if (matches.length !== 1) {
    // The Vice Principal profile is a dedicated official page and may not
    // appear in department staff cards; answer this supported role directly
    // so an LLM quota outage doesn't reduce a known fact to a search button.
    if (asksVicePrincipal) {
      return {
        person: null,
        answer: 'The MITS Vice Principal page identifies Dr. Chikku Abraham as Vice Principal and a Professor in the Electrical and Electronics Engineering Department. The profile lists expertise in Power Electronic Converters, Renewable Energy Integration, and Energy Conservation & Management.',
      }
    }
    return null
  }

  const person = matches[0]
  const department = person.department ? ` They are listed in ${person.department}.` : ''
  const interests = person.interests?.length
    ? ` The directory lists expertise in ${person.interests.join(', ')}.`
    : ''
  return {
    person,
    answer: `${person.name} is listed as ${person.designation} at Muthoot Institute of Technology and Science (MITS).${department}${interests}`,
  }
}

function createTimestamp() {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

// The browser's own Malayalam speech recognition (Web Speech API, 'ml-IN')
// has been observed to lose track of the language entirely once a spoken
// utterance includes a number -- a real Malayalam sentence like "2026
// ബാച്ചിലെ പ്ലേസ്മെന്റ് സ്ഥിതിവിവരക്കണക്കുകൾ" came back transcribed almost
// entirely as English words, with only the year itself surviving
// correctly. That's a limitation of the browser's own recognizer, not
// something this app's code can fix -- but silently submitting that
// botched, now-mostly-English transcript as if it were the real question
// is its own separate problem: it gets answered in English even though
// the person asked in Malayalam, which is confusing in a different way
// than an obviously-wrong transcript would be. Catching the specific
// signature of this failure (ML mode was selected, but the result that
// came back has no Malayalam script in it at all) and asking to repeat
// instead turns a silent wrong-language answer into a clear, actionable
// "that didn't come through right" moment.
const MALAYALAM_SCRIPT_PATTERN = /[ഀ-ൿ]/
const EXPLICIT_ROUTE_QUESTION_PATTERN = /\b(?:lead|guide|take|bring|navigate)\s+me\s+to\b|\b(?:directions?|route|navigation|way)\s+to\b|\bhow\s+to\s+reach\b/i
const PLACE_LOCATION_QUESTION_PATTERN = /\b(?:where\s+(?:is|are|can\s+i\s+find)|location\s+of|where\s+is\s+the\s+location\s+of)\b/i

// Match a student's question to the existing feature tiles. The answer
// remains in chat; these links give the student a direct way to explore
// the relevant page afterwards.
function getRelatedSections(question, hasMatchedPlace = false) {
  const text = (question || '').toLowerCase()
  const sections = []

  if (/\b(placement|placements|placed|recruiter|recruitment|salary|package|offers?)\b/.test(text)) {
    sections.push({
      label: 'Explore placements',
      path: '/placements',
      fallbackText: 'You can view batch-wise placement information on the Placements page. Select Explore placements below to see it.',
      icon: BriefcaseBusiness,
    })
  }
  if (/\b(admission|admissions|eligib\w*|apply|application|applications|keam|cut[ -]?off)\b/.test(text)) {
    sections.push({
      label: 'Explore admissions',
      path: '/admissions',
      fallbackText: 'Admission eligibility and application information are available on the Admissions page. Select Explore admissions below to see them.',
      icon: GraduationCap,
    })
  }
  if (/\b(departments?|branches?|courses?|programs?|programmes?|curriculum|syllabus)\b/.test(text)) {
    sections.push({
      label: 'Explore departments',
      path: '/departments',
      fallbackText: 'You can browse the college departments and courses on the Departments page. Select Explore departments below to see them.',
      icon: Building2,
    })
  }
  const asksAboutNamedPersonLocation = /\bwhere\s+(?:is|are)\s+[a-z][a-z'-]+(?:['’]s)?\s+(?:location|office)\b/i.test(text)
  if (/\b(teacher|teachers|faculty|professor|professors|hod|principal|staff)\b/.test(text) || asksAboutNamedPersonLocation) {
    sections.push({
      label: 'Search faculty and staff',
      path: '/assistant',
      focusFacultySearch: true,
      fallbackText: 'You can search for faculty and staff using the search section below.',
      icon: Users,
    })
  }
  if (EXPLICIT_ROUTE_QUESTION_PATTERN.test(text) || (hasMatchedPlace && PLACE_LOCATION_QUESTION_PATTERN.test(text))) {
    sections.push({
      label: 'Open campus navigation',
      path: '/navigation',
      fallbackText: 'You can browse supported campus places in Campus Navigation. Select Open campus navigation below.',
      icon: MapPinned,
    })
  }

  return sections
}

function isNotFoundAnswer(answer) {
  const normalized = (answer || '').toLowerCase().replace(/[’‘]/g, "'")
  return normalized.includes("couldn't find that information") ||
    normalized.includes("don't have enough information to answer that confidently") ||
    normalized.includes('കണ്ടെത്താൻ കഴിഞ്ഞില്ല')
}

function getHelpfulFallback(question, sections) {
  const isMalayalam = /[ഀ-ൿ]/.test(question)
  if (!isMalayalam) {
    if (sections.length === 0) {
      const asksAboutTickets = /\b(ticket|tickets|book|booking|showtime|movie|film)\b/i.test(question)
      const asksWhoSomeoneIs = /^\s*who\s+(?:is|are)\s+(?:the\s+)?[\w'’-]+/i.test(question)
      if (asksWhoSomeoneIs) {
        return "I couldn’t find that person in the available MITS campus information. If you mean a MITS student, faculty member, or staff member, share their full name or department and I’ll help you look."
      }
      return asksAboutTickets
        ? "I’m NAVIKA, the MITS campus assistant. I can help with campus people, departments, admissions, placements, and locations, but I can’t check live movie ticket availability or book tickets."
        : "I’m NAVIKA, the MITS campus assistant. I can help with campus people, departments, admissions, placements, and locations. Ask me something about MITS and I’ll help you find it."
    }
    return sections.length === 1
      ? sections[0].fallbackText
      : 'You can explore these campus topics in the sections below.'
  }

  if (sections.length !== 1) return 'താഴെയുള്ള വിഭാഗങ്ങളിൽ ഈ ക്യാമ്പസ് വിവരങ്ങൾ പരിശോധിക്കാം.'
  const malayalamFallbacks = {
    '/placements': 'ബാച്ച് തിരിച്ചുള്ള പ്ലേസ്‌മെന്റ് വിവരങ്ങൾ പ്ലേസ്‌മെന്റ് പേജിൽ കാണാം. വിശദാംശങ്ങൾക്കായി താഴെയുള്ള ബട്ടൺ തിരഞ്ഞെടുക്കൂ.',
    '/admissions': 'പ്രവേശന യോഗ്യതയും അപേക്ഷാ വിവരങ്ങളും അഡ്മിഷൻസ് പേജിൽ കാണാം. വിശദാംശങ്ങൾക്കായി താഴെയുള്ള ബട്ടൺ തിരഞ്ഞെടുക്കൂ.',
    '/departments': 'കോളേജിലെ വകുപ്പുകളും കോഴ്സുകളും ഡിപ്പാർട്ട്മെന്റ്സ് പേജിൽ കാണാം. വിശദാംശങ്ങൾക്കായി താഴെയുള്ള ബട്ടൺ തിരഞ്ഞെടുക്കൂ.',
    '/assistant': 'അധ്യാപകരെയും ജീവനക്കാരെയും തിരയാൻ താഴെയുള്ള ബട്ടൺ തിരഞ്ഞെടുക്കൂ.',
    '/navigation': 'ക്യാമ്പസ് നാവിഗേഷനിൽ പിന്തുണയ്ക്കുന്ന സ്ഥലങ്ങൾ കാണാൻ താഴെയുള്ള ബട്ടൺ തിരഞ്ഞെടുക്കൂ.',
  }
  return malayalamFallbacks[sections[0].path]
}

export default function Assistant() {
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const nextMessageId = useRef(1)
  const [messages, setMessages] = useState([
    { id: 0, speaker: 'NAVIKA', text: 'How can I help you?', timestamp: createTimestamp() },
  ])
  const [loading, setLoading] = useState(false)
  const [facultyDirectory, setFacultyDirectory] = useState([])
  const [facultyStatus, setFacultyStatus] = useState('loading') // 'loading' | 'ready' | 'failed'
  // The faculty member currently shown in the centered flashcard popup
  // (see FacultyFlashcard), or null when it's closed.
  const [facultyCard, setFacultyCard] = useState(null)
  // Collapsed by default -- six chips sitting open above every chat felt
  // crowded; tucking them behind a toggle keeps the first screen mostly
  // just the faculty search and the chat itself.
  const [isSampleQuestionsOpen, setIsSampleQuestionsOpen] = useState(false)
  const [voiceStatus, setVoiceStatus] = useState('')
  const [isListening, setIsListening] = useState(false)
  const [voiceDraftPending, setVoiceDraftPending] = useState(false)
  // Which language the mic listens for — has to be chosen up front,
  // unlike typed text: a speech recognizer needs to know what language
  // to expect *before* it starts listening, it can't detect that from
  // the audio after the fact the way clean_text() can detect Malayalam
  // script from typed text. Voice *output* has no such constraint — it's
  // auto-detected per response in chatApi.js from the answer text itself.
  const [inputLang, setInputLang] = useState('en')
  // Which message is currently being spoken, by id — not a plain
  // isSpeaking boolean, since a per-message speaker button (below) needs
  // to know specifically WHICH message that is, and only one utterance
  // can ever be playing at once regardless of which button started it.
  const [speakingMessageId, setSpeakingMessageId] = useState(null)
  const lastVoiceTranscriptRef = useRef('')
  const suggestions = useMemo(() => demoSuggestions, [])

  // A kiosk home-screen button (Home.jsx) can deep-link straight into an
  // answer instead of landing on an empty chat -- navigate('/assistant',
  // { state: { presetQuery: '...' } }) for a one-tap question, or
  // { state: { focusFacultySearch: true } } to land with the faculty
  // search box already open.
  const location = useLocation()
  const [focusFacultySearch, setFocusFacultySearch] = useState(() => Boolean(location.state?.focusFacultySearch))

  useEffect(() => {
    if (location.state?.focusFacultySearch) setFocusFacultySearch(true)
  }, [location.key, location.state])

  // Fetched once per page load, not per keystroke in FacultySearch --
  // it's a stable list until the site is re-crawled and the backend
  // restarted, so there's nothing to gain from re-fetching it on every
  // search.
  const loadFacultyDirectory = () => getFacultyDirectory().then((faculty) => {
    setFacultyDirectory(faculty)
    setFacultyStatus(faculty.length > 0 ? 'ready' : 'failed')
  })

  useEffect(() => {
    loadFacultyDirectory()
  }, [])

  // Single toggle shared by the header "Voice response" button and every
  // per-message speaker button: pressing the control for whichever
  // message is already playing stops it; pressing any other one starts
  // (and replaces) playback for that message instead.
  const speakMessage = (id, text) => {
    if (speakingMessageId === id) {
      voiceControls.stopVoiceResponse()
      setSpeakingMessageId(null)
      return
    }

    const result = voiceControls.startVoiceResponse(text, {
      onStart: () => setSpeakingMessageId(id),
      onEnd: () => setSpeakingMessageId((current) => (current === id ? null : current)),
    })

    if (!result.ok) {
      setVoiceStatus(result.message)
    }
  }

  const handleAsk = async (submittedQuery = query) => {
    const trimmed = (submittedQuery || '').trim()
    if (!trimmed) return

    setMessages((current) => [...current, { id: nextMessageId.current++, speaker: 'USER', text: trimmed, timestamp: createTimestamp() }])
    setQuery('')
    setVoiceDraftPending(false)
    setVoiceStatus('')
    setLoading(true)

    const roleIdentity = resolveRoleIdentityQuestion(trimmed, facultyDirectory)
    const response = roleIdentity
      ? { text: roleIdentity.answer, places: [] }
      : await askNavika(trimmed)
    setLoading(false)

    const hasMatchedPlace = (response.places || []).length > 0
    const isNavigationQuestion = EXPLICIT_ROUTE_QUESTION_PATTERN.test(trimmed) ||
      (hasMatchedPlace && PLACE_LOCATION_QUESTION_PATTERN.test(trimmed))
    const asksRoleIdentity = /\b(?:who\s+(?:is|are)|who's|name\s+of)\b.*\b(?:vice[-\s]+)?principal\b/i.test(trimmed)
    const responseHasAnswer = Boolean(response.text) && !isNotFoundAnswer(response.text) &&
      !/\bi found .{1,80} in the campus map\. use [“"]?show me the way/i.test(response.text)
    // Place matching is also used to enrich campus identity answers. Only
    // navigation questions should render a route card in the conversation.
    const navigationPlaces = isNavigationQuestion ? (response.places || []) : []
    const relatedSections = getRelatedSections(trimmed, hasMatchedPlace).filter((section) => {
      if (roleIdentity && section.path === '/assistant') return false
      if (asksRoleIdentity && responseHasAnswer && section.path === '/assistant') return false
      if (!navigationPlaces.length) return true
      if (section.path === '/navigation') return false
      return !(isNavigationQuestion && section.path === '/assistant')
    })
    const isMapOnlyReply = /\bi found .{1,80} in the campus map\. use [“"]?show me the way/i.test(response.text || '')
    const answerText = isNotFoundAnswer(response.text)
      ? getHelpfulFallback(trimmed, relatedSections)
      : isMapOnlyReply && !isNavigationQuestion
        ? /\bprincipal\b/i.test(trimmed)
          ? "I found the Principal’s Office on the campus map, but that does not identify who holds the role. Use Search faculty and staff below to check the available staff information."
          : "I found a matching campus place, but your question asks for information rather than directions. Ask where the place is if you’d like a route."
        : response.text

    const responseId = nextMessageId.current++
    setMessages((current) => [...current, {
      id: responseId,
      speaker: 'NAVIKA',
      text: answerText,
      places: navigationPlaces,
      relatedSections,
      timestamp: createTimestamp(),
    }])

    if (response.kind === 'route') {
      setVoiceStatus('Route guidance ready for navigation.')
    }

    speakMessage(responseId, answerText)
  }

  // Fires once on page load when a kiosk home-screen button sent a
  // preset question (see the location.state comment above) -- the
  // empty dependency array plus the ref guard means this can never
  // re-fire on a later re-render, only on the initial mount.
  const hasAskedPreset = useRef(false)
  useEffect(() => {
    const presetQuery = location.state?.presetQuery
    if (presetQuery && !hasAskedPreset.current) {
      hasAskedPreset.current = true
      handleAsk(presetQuery)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Answers instantly from the already-fetched directory data instead of
  // calling handleAsk/askNavika -- no backend round trip, no LLM call.
  // Opens the flashcard rather than posting chat bubbles: this is a
  // single self-contained lookup, not part of the conversation transcript.
  const handleFacultySelect = (person) => {
    setFacultyCard(person)
    speakMessage(FACULTY_CARD_ID, facultySpeechText(person))
  }

  const closeFacultyCard = () => {
    if (speakingMessageId === FACULTY_CARD_ID) {
      voiceControls.stopVoiceResponse()
      setSpeakingMessageId(null)
    }
    setFacultyCard(null)
  }

  const handleVoiceInput = () => {
    // Toggle: pressing the mic again while it's already listening cancels
    // it instead of starting a second, overlapping session — this is the
    // only way to back out of voice input without either waiting for the
    // browser's own silence detection or submitting a partial sentence.
    if (isListening) {
      voiceControls.stopVoiceInput()
      return
    }

    // The browser reports "ended" right after an error; the error stays on screen.
    let voiceFailed = false
    let voiceTranscriptCaptured = false
    const result = voiceControls.startVoiceInput({
      lang: inputLang,
      onStart: () => {
        setIsListening(true)
        // Kept in English regardless of inputLang rather than hardcoding
        // a Malayalam translation here — the toggle buttons already show
        // which mode is active, and this is just a status line, not
        // something whose correctness the bilingual feature itself
        // depends on (unlike the actual chat responses, which the LLM
        // generates natively rather than a hardcoded string here).
        setVoiceStatus(`Listening for ${inputLang === 'ml' ? 'Malayalam' : 'English'}... (press the mic again to stop)`)
      },
      // Live captions are drafts too. They may fill the input, but never
      // submit automatically or through Enter while voice text is pending.
      onInterimResult: (transcript) => {
        setQuery(transcript)
        setVoiceDraftPending(true)
      },
      // A complete utterance becomes an editable draft. Sending is a
      // separate, explicit action through the Ask NAVIKA button.
      onResult: (transcript) => {
        const cleanedTranscript = transcript.trim()
        if (!cleanedTranscript || cleanedTranscript === lastVoiceTranscriptRef.current) {
          return
        }

        // See MALAYALAM_SCRIPT_PATTERN above: ML mode selected, but the
        // browser's recognizer produced no Malayalam script at all --
        // the transcript is kept in the input box (so it's visible and
        // editable) but NOT auto-submitted, rather than silently sending
        // a botched, likely-wrong-language question and getting an
        // English answer back to a Malayalam question.
        if (inputLang === 'ml' && !MALAYALAM_SCRIPT_PATTERN.test(cleanedTranscript)) {
          lastVoiceTranscriptRef.current = cleanedTranscript
          voiceTranscriptCaptured = true
          setQuery(cleanedTranscript)
          setVoiceDraftPending(true)
          setVoiceStatus("This transcript may not be Malayalam. Review or edit it, then click ASK NAVIKA to send.")
          return
        }

        lastVoiceTranscriptRef.current = cleanedTranscript
        voiceTranscriptCaptured = true
        setQuery(cleanedTranscript)
        setVoiceDraftPending(true)
        setVoiceStatus('Voice captured. Review or edit the text, then click ASK NAVIKA to send.')
      },
      onError: (message) => {
        voiceFailed = true
        setVoiceStatus(message)
      },
      onEnd: () => {
        setIsListening(false)
        if (!voiceFailed && !voiceTranscriptCaptured) setVoiceStatus('Voice input stopped. No complete transcript was captured; press the mic to try again.')
      },
    })

    if (!result.ok) {
      setVoiceStatus(result.message)
      return
    }
  }

  const lastNavikaMessage = [...messages].reverse().find((message) => message.speaker === 'NAVIKA')
  const isHeaderSpeaking = lastNavikaMessage != null && speakingMessageId === lastNavikaMessage.id

  return (
    <div className="space-y-5">
      <div className="relative rounded-2xl border-[3px] border-ink-900 bg-ink-900 p-5 shadow-[6px_6px_0_0_#d8151c]">
        <span className="absolute -top-3 left-5 -rotate-3 rounded-md border-[2px] border-ink-900 bg-accent-400 px-2 py-0.5 text-[10px] font-black uppercase tracking-[0.1em] text-ink-900">
          NAVIKA ASSISTANT
        </span>
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-[10px] font-bold uppercase tracking-[0.28em] text-brand-400">NAVIKA AI ASSISTANT</div>
            <h2 className="mt-2 text-2xl font-black text-white">How can I help you?</h2>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex rounded-lg border-[2px] border-white/20 p-1 text-xs font-bold" title="Voice input language">
              {[
                { code: 'en', label: 'EN' },
                { code: 'ml', label: 'ML' },
              ].map(({ code, label }) => (
                <button
                  key={code}
                  type="button"
                  disabled={isListening}
                  onClick={() => setInputLang(code)}
                  className={`rounded px-2.5 py-1.5 transition disabled:cursor-not-allowed disabled:opacity-50 ${
                    inputLang === code ? 'bg-accent-400 text-ink-900' : 'text-white/60 hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <VoiceButton label={isListening ? "Stop listening" : "Voice input"} active={isListening} onClick={handleVoiceInput} />
            <VoiceButton
              label={isHeaderSpeaking ? "Stop speaking" : "Voice response"}
              active={isHeaderSpeaking}
              variant="output"
              onClick={() => lastNavikaMessage && speakMessage(lastNavikaMessage.id, lastNavikaMessage.text)}
            />
          </div>
        </div>
      </div>

      <div className="rounded-2xl border-[3px] border-ink-900 bg-white p-4 shadow-[6px_6px_0_0_#160f0f]">
        {/* Only shown when this page was opened from the dedicated "Find a
            Teacher" tile (Home.jsx) -- the generic "Ask Anything" chat
            already has its own way to ask about a teacher (typing the
            question), so showing this same dropdown there too would just
            be a second, redundant way to do the same lookup. */}
        {focusFacultySearch && (
          <FacultySearch faculty={facultyDirectory} onSelect={handleFacultySelect} autoFocus={focusFacultySearch} />
        )}
        {focusFacultySearch && facultyStatus === 'loading' && (
          <p className="mb-4 rounded-xl bg-slate-100 p-3 text-sm font-semibold text-slate-600">Loading the teacher list…</p>
        )}
        {focusFacultySearch && facultyStatus === 'failed' && (
          <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border-[3px] border-ink-900 bg-amber-50 p-4">
            <p className="font-semibold text-amber-900">The teacher list could not load. The NAVIKA server may not be running.</p>
            <button type="button" onClick={() => { setFacultyStatus('loading'); loadFacultyDirectory() }} className="rounded-xl border-[3px] border-ink-900 bg-white px-4 py-2 font-bold text-ink-900">
              Try again
            </button>
          </div>
        )}

        <div className="mb-4">
          <button
            type="button"
            onClick={() => setIsSampleQuestionsOpen((open) => !open)}
            aria-expanded={isSampleQuestionsOpen}
            className="flex w-full items-center justify-between rounded-xl border-[3px] border-ink-900 bg-brand-100 px-3.5 py-2.5 text-sm font-extrabold text-ink-900 transition hover:bg-brand-200"
          >
            <span>Sample Questions</span>
            <ChevronDown
              className={`h-4 w-4 transition-transform ${isSampleQuestionsOpen ? 'rotate-180' : ''}`}
            />
          </button>
          {isSampleQuestionsOpen && (
            <div className="mt-3">
              <SuggestedQuestions suggestions={suggestions} onSelect={handleAsk} />
            </div>
          )}
        </div>

        <div className="space-y-3 rounded-xl border-[3px] border-ink-900 bg-cream-50 p-4">
          <div className="max-h-[440px] overflow-y-auto pr-2">
            {messages.map((message) => (
              <ChatMessage
                key={message.id}
                speaker={message.speaker}
                text={message.text}
                places={message.places}
                onNavigateToPlace={(placeId) => navigate(`/navigation?to=${encodeURIComponent(placeId)}`)}
                relatedSections={message.relatedSections}
                onNavigateToSection={(section) => navigate(section.path, {
                  state: section.focusFacultySearch ? { focusFacultySearch: true } : undefined,
                })}
                timestamp={message.timestamp}
                isSpeaking={speakingMessageId === message.id}
                onToggleSpeak={message.speaker === 'NAVIKA' ? () => speakMessage(message.id, message.text) : undefined}
              />
            ))}
            {loading && <ChatMessage speaker="NAVIKA" text="" timestamp={createTimestamp()} isLoading />}
          </div>

          <div className="mt-4 flex gap-3">
            <VoiceButton label={isListening ? "Stop listening" : "Voice input"} active={isListening} onClick={handleVoiceInput} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return
                if (isListening) {
                  event.preventDefault()
                  return
                }
                if (voiceDraftPending) {
                  event.preventDefault()
                  setVoiceStatus('Click ASK NAVIKA to send the voice transcript after reviewing it.')
                  return
                }
                handleAsk()
              }}
              placeholder="Ask something about the campus..."
              className="flex-1 rounded-xl border-[3px] border-ink-900 bg-white px-4 py-3 text-sm text-ink-900 outline-none placeholder:text-slate-400"
            />
            <Button variant="brutal" onClick={() => handleAsk()} className="gap-2 rounded-xl px-5 py-3">
              <span>ASK NAVIKA</span>
              <ArrowUp className="h-4 w-4" />
            </Button>
          </div>

          {voiceStatus && (
            <div className="mt-2 inline-block rounded-md border-[2px] border-ink-900 bg-accent-300 px-3 py-1 text-xs font-bold text-ink-900">
              {voiceStatus}
            </div>
          )}
        </div>
      </div>

      <FacultyFlashcard
        person={facultyCard}
        onClose={closeFacultyCard}
        isSpeaking={speakingMessageId === FACULTY_CARD_ID}
        onToggleSpeak={() => facultyCard && speakMessage(FACULTY_CARD_ID, facultySpeechText(facultyCard))}
      />
    </div>
  )
}
