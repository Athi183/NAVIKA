/** Small Muthoot mark cropped from the user-provided splash storyboard reference. */
export default function MuthootMark({ className = '', showName = true }) {
  return (
    <span className={`muthoot-brand ${className}`} aria-label="Muthoot Group">
      <img className="muthoot-brand__mark" src="/images/muthoot-mark.png" alt="Muthoot logo" />
      {showName && <span className="muthoot-brand__name">MUTHOOT GROUP</span>}
    </span>
  )
}
