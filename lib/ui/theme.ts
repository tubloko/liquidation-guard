// Theme choice ("lg:theme" in localStorage), applied before first paint by the inline script in app/layout.tsx.
// Kept in a plain module (not "use client"): a server component can only inline a string it can read, and an export
// of a client module is an opaque reference on the server.
export const THEME_KEY = "lg:theme";
/** Runs in <head> before first paint (no flash). */
export const THEME_SCRIPT = `try{var t=localStorage.getItem("${THEME_KEY}");document.documentElement.dataset.theme=t==="light"?"light":"dark"}catch(e){}`;
