// Inline icon set (stroke 1.75, 24 px grid). No icon library: the app needs ~20 glyphs.
import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };
const base = ({ size = 16, ...p }: P) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.75,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
  focusable: false,
  ...p,
});

export const Check = (p: P) => <svg {...base(p)}><path d="m5 12.500 4.500 4.500L19 7.500" /></svg>;
export const CheckCircle = (p: P) => <svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="m8.500 12.300 2.500 2.500 4.500-5" /></svg>;
export const Eye = (p: P) => <svg {...base(p)}><path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12Z" /><circle cx="12" cy="12" r="2.800" /></svg>;
export const Alert = (p: P) => <svg {...base(p)}><path d="M12 4 2.800 19.500h18.400L12 4Z" /><path d="M12 10v4.500M12 17.200v.100" /></svg>;
export const XOctagon = (p: P) => <svg {...base(p)}><path d="M8.300 3h7.400L21 8.300v7.400L15.700 21H8.300L3 15.700V8.300L8.300 3Z" /><path d="m9.500 9.500 5 5m0-5-5 5" /></svg>;
export const Help = (p: P) => <svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="M9.700 9.500a2.400 2.400 0 1 1 3.500 2.100c-.800.500-1.200 1-1.200 1.900M12 16.700v.100" /></svg>;
export const Shield = (p: P) => <svg {...base(p)}><path d="M12 3 4.500 6v5.500c0 4.500 3 8 7.500 9.500 4.500-1.500 7.500-5 7.500-9.500V6L12 3Z" /><path d="m9 12 2.200 2.200L15.200 10" /></svg>;
export const Lock = (p: P) => <svg {...base(p)}><rect x="5" y="10.500" width="14" height="9.500" rx="2" /><path d="M8 10.500V8a4 4 0 0 1 8 0v2.500" /></svg>;
export const ArrowDown = (p: P) => <svg {...base(p)}><path d="M12 5v14m0 0-5.500-5.500M12 19l5.500-5.500" /></svg>;
export const ArrowUp = (p: P) => <svg {...base(p)}><path d="M12 19V5m0 0L6.500 10.500M12 5l5.500 5.500" /></svg>;
export const ArrowRight = (p: P) => <svg {...base(p)}><path d="M5 12h14m0 0-5.500-5.500M19 12l-5.500 5.500" /></svg>;
export const Reset = (p: P) => <svg {...base(p)}><path d="M4 12a8 8 0 1 0 2.600-5.900" /><path d="M4 4.500v4h4" /></svg>;
export const Sun = (p: P) => <svg {...base(p)}><circle cx="12" cy="12" r="3.800" /><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600 7 7M17 17l1.400 1.400M18.400 5.600 17 7M7 17l-1.400 1.400" /></svg>;
export const Moon = (p: P) => <svg {...base(p)}><path d="M20 14.500A8 8 0 0 1 9.500 4a8 8 0 1 0 10.500 10.500Z" /></svg>;
export const Copy = (p: P) => <svg {...base(p)}><rect x="8.500" y="8.500" width="11" height="11" rx="2.200" /><path d="M15.500 8.500V6.700a2.200 2.200 0 0 0-2.200-2.200H6.700a2.200 2.200 0 0 0-2.200 2.200v6.600a2.200 2.200 0 0 0 2.200 2.200h1.800" /></svg>;
export const External = (p: P) => <svg {...base(p)}><path d="M14 5h5v5M19 5l-8.500 8.500M11 6.500H7A2 2 0 0 0 5 8.500V17a2 2 0 0 0 2 2h8.500a2 2 0 0 0 2-2v-4" /></svg>;
export const Plus = (p: P) => <svg {...base(p)}><path d="M12 5.500v13M5.500 12h13" /></svg>;
export const Info = (p: P) => <svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="M12 11v5.500M12 7.700v.100" /></svg>;
export const Close = (p: P) => <svg {...base(p)}><path d="m6.500 6.500 11 11m0-11-11 11" /></svg>;
export const Message = (p: P) => <svg {...base(p)}><path d="M7 4h10a2.500 2.500 0 0 1 2.500 2.500v7a2.500 2.500 0 0 1-2.500 2.500h-6.500L6 19.500V16H7a2.500 2.500 0 0 1-2.500-2.500v-7A2.500 2.500 0 0 1 7 4Z" /><path d="M8.500 8.500h7M8.500 11.500h4.500" /></svg>;
export const Bell = (p: P) => <svg {...base(p)}><path d="M6 16.500V11a6 6 0 1 1 12 0v5.500l1.500 1.500h-15L6 16.500Z" /><path d="M10 20.500a2.200 2.200 0 0 0 4 0" /></svg>;
export const Wallet = (p: P) => <svg {...base(p)}><path d="M4 7.500A2.500 2.500 0 0 1 6.500 5H17v3" /><rect x="4" y="8" width="16" height="11" rx="2.500" /><path d="M16 13.500h.100" /></svg>;
export const Search = (p: P) => <svg {...base(p)}><circle cx="11" cy="11" r="6.500" /><path d="m16 16 4 4" /></svg>;
export const Layers = (p: P) => <svg {...base(p)}><path d="m12 4 8.500 4.500L12 13 3.500 8.500 12 4Z" /><path d="m3.500 12.500 8.500 4.500 8.500-4.500M3.500 16.500 12 21l8.500-4.500" /></svg>;
export const Sliders = (p: P) => <svg {...base(p)}><path d="M4 8h9M17 8h3M4 16h3M11 16h9" /><circle cx="15" cy="8" r="2" /><circle cx="9" cy="16" r="2" /></svg>;
export const Flame = (p: P) => <svg {...base(p)}><path d="M12 3c.500 3.500 5 5 5 10a5 5 0 0 1-10 0c0-1.800.800-3 1.800-4 .200 1.500 1 2.300 1.700 2.500C10 8.500 10.500 5.500 12 3Z" /></svg>;
export const Github = (p: P) => (
  <svg {...base({ ...p, strokeWidth: 0 })} fill="currentColor">
    <path d="M12 2.500a9.500 9.500 0 0 0-3 18.500c.500.100.700-.200.700-.500v-1.700c-2.700.600-3.300-1.200-3.300-1.200-.400-1.100-1.100-1.400-1.100-1.400-.900-.600.100-.600.100-.600 1 .100 1.500 1 1.500 1 .900 1.500 2.300 1.100 2.900.800.100-.600.300-1.100.600-1.300-2.100-.200-4.400-1.100-4.400-4.700 0-1 .400-1.900 1-2.600-.100-.200-.400-1.200.100-2.500 0 0 .800-.300 2.600 1a9 9 0 0 1 4.800 0c1.800-1.300 2.600-1 2.600-1 .500 1.300.200 2.300.100 2.500.600.700 1 1.600 1 2.600 0 3.600-2.200 4.400-4.400 4.700.300.300.700.900.700 1.800V20.500c0 .300.200.600.700.500A9.500 9.500 0 0 0 12 2.500Z" />
  </svg>
);
export const Spinner = ({ size = 16, ...p }: P) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className="spin" aria-hidden focusable={false} {...p}>
    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2.500" />
    <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.500" strokeLinecap="round" />
  </svg>
);
export const Pencil = (p: P) => <svg {...base(p)}><path d="M4.500 19.500l1-4L16 5a2.100 2.100 0 0 1 3 3L8.500 18.500l-4 1Z" /><path d="m14.500 6.500 3 3" /></svg>;
export const Trash = (p: P) => <svg {...base(p)}><path d="M5 7h14M10 7V5h4v2M7 7l.800 11.500a1.500 1.500 0 0 0 1.500 1.500h5.400a1.500 1.500 0 0 0 1.500-1.500L17 7" /></svg>;
export const Chevron = (p: P) => <svg {...base(p)}><path d="m6.500 9.500 5.500 5.500 5.500-5.500" /></svg>;
export const Gear = (p: P) => <svg {...base(p)}><circle cx="12" cy="12" r="3" /><path d="M12 3.500v2.200M12 18.300v2.200M3.500 12h2.200M18.300 12h2.200M6 6l1.600 1.600M16.400 16.400 18 18M18 6l-1.600 1.600M7.600 16.400 6 18" /></svg>;
export const Bolt = (p: P) => <svg {...base(p)}><path d="M13 3 5 13.500h6L10.500 21 19 10.500h-6L13 3Z" /></svg>;
export const Swap = (p: P) => <svg {...base(p)}><path d="M7 4.500 3.500 8 7 11.500M3.500 8h14M17 12.500l3.500 3.500-3.500 3.500M20.500 16h-14" /></svg>;
export const Code = (p: P) => <svg {...base(p)}><path d="m8.500 7.500-5 4.500 5 4.500M15.500 7.500l5 4.500-5 4.500M13.500 5l-3 14" /></svg>;
export const Clock = (p: P) => <svg {...base(p)}><circle cx="12" cy="12" r="8.500" /><path d="M12 7.500V12l3 2" /></svg>;
export const Gauge = (p: P) => <svg {...base(p)}><path d="M4.500 17a8.500 8.500 0 1 1 15 0" /><path d="m12 13 4-4.500" /><circle cx="12" cy="13" r="1.300" /></svg>;
export const Bank = (p: P) => <svg {...base(p)}><path d="M3.500 9.500 12 4l8.500 5.500M5 9.500h14M6.500 10v7M10.300 10v7M13.700 10v7M17.500 10v7M4 19.500h16" /></svg>;
export const Expand = (p: P) => <svg {...base(p)}><path d="M14 4.500h5.500V10M19.500 4.500 13 11M10 19.500H4.500V14M4.500 19.500 11 13" /></svg>;
export const Play = (p: P) => <svg {...base(p)}><path d="M8 5.500v13l10.500-6.500L8 5.500Z" /></svg>;
export const Pause = (p: P) => <svg {...base(p)}><path d="M8.500 5.500v13M15.500 5.500v13" /></svg>;
export const Hourglass = (p: P) => <svg {...base(p)}><path d="M7 4h10M7 20h10M8 4c0 4 8 4.500 8 8s-8 4-8 8M16 4c0 4-8 4.500-8 8s8 4 8 8" /></svg>;
/** Ask Krok (the AI assistant): a four-point sparkle with a small one beside it. */
export const Sparkle = (p: P) => <svg {...base(p)}><path d="M10 3.500c.600 3.700 2.800 5.900 6.500 6.500-3.700.600-5.900 2.800-6.500 6.500-.600-3.700-2.800-5.900-6.500-6.500 3.700-.600 5.900-2.800 6.500-6.500Z" /><path d="M18 14.500c.300 1.700 1.300 2.700 3 3-1.700.300-2.700 1.300-3 3-.300-1.700-1.300-2.700-3-3 1.700-.300 2.700-1.300 3-3Z" /></svg>;
