export default function GoalRing({ pct, reached, size = 88 }: { pct: number; reached?: boolean; size?: number }) {
  const r = 20;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={`${pct}% saved`}>
      <svg viewBox="0 0 48 48" className="h-full w-full -rotate-90" aria-hidden="true">
        <circle cx="24" cy="24" r={r} fill="none" stroke="#e2e8f0" strokeWidth="4.5" />
        <circle
          cx="24"
          cy="24"
          r={r}
          fill="none"
          stroke="#059669"
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - Math.min(1, pct / 100))}
          className="transition-[stroke-dashoffset] duration-700"
        />
      </svg>
      <span className={`absolute inset-0 flex items-center justify-center text-sm font-semibold ${reached ? "text-accent-700" : "text-ink-900"}`}>{pct}%</span>
    </div>
  );
}
