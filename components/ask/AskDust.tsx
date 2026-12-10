// "Magic dust": a few four-point sparkles that twinkle around an Ask element (components/ask/ask.css, [data-ask="dust"]).
// Decoration only: hidden from assistive tech, CSS animation only, static under Reduce motion, paused in a hidden tab.
export default function AskDust({ n = 4 }: { /** Sparkles, 1 to 5. */ n?: number }) {
  return (
    <span data-ask="dust" aria-hidden>
      {Array.from({ length: Math.max(1, Math.min(5, n)) }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  );
}
