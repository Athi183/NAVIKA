export default function InstructionLanguageToggle({ language, onChange }) {
  const showingMalayalam = language === 'ml'
  return (
    <button
      type="button"
      onClick={() => onChange(showingMalayalam ? 'en' : 'ml')}
      aria-label={showingMalayalam ? 'Show route instructions in English' : 'Show route instructions in Malayalam'}
      aria-pressed={showingMalayalam}
      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-bold text-slate-800 hover:bg-slate-100"
    >
      {showingMalayalam ? 'English' : 'മലയാളം'}
    </button>
  )
}
