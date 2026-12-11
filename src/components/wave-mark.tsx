import { cn } from "cn";

/** The AppWave wave underline as a static mark (DESIGN.md: empty states, wordmark). */
export function WaveMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 12" fill="none" aria-hidden="true" className={cn("text-text-decor", className)}>
      <path d="M1 6c3.2-4.4 6.4-4.4 9.6 0s6.4 4.4 9.6 0 6.4-4.4 9.6 0 6.4 4.4 9.2 0" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex flex-col gap-0.5 text-lg leading-none font-semibold tracking-tight", className)}>
      mailocean
      <WaveMark className="h-2 w-10 text-brand-ink" />
    </span>
  );
}
