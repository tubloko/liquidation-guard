"use client";
// Dark by default; the choice is stored in localStorage ("lg:theme") and applied before paint by the inline
// script in app/layout.tsx (lib/ui/theme.ts).
import { useEffect, useState } from "react";
import { Moon, Sun } from "./icons";
import { THEME_KEY } from "@/lib/ui/theme";
import { Button } from "./Button";


export default function ThemeToggle({ className = "" }: { className?: string }) {
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  useEffect(() => setTheme(document.documentElement.dataset.theme === "light" ? "light" : "dark"), []);
  const flip = () => {
    const next = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {}
    setTheme(next);
  };
  return (
    <Button variant="ghost" icon className={className} onClick={flip} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`} title="Theme">
      {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
    </Button>
  );
}
