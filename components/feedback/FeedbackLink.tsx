"use client";
// The Feedback entry in the header (desktop) and the footer; opens the same dialog as the floating button.
import { Button } from "@/components/ui/Button";
import { Message } from "@/components/ui/icons";
import { openFeedback, preloadFeedback } from "./open";

export default function FeedbackLink({ place }: { place: "header" | "footer" }) {
  if (place === "header")
    return (
      <Button variant="ghost" size="sm" className="hidden lg:inline-flex" onClick={openFeedback} onPointerEnter={preloadFeedback} aria-haspopup="dialog">
        <Message size={15} /> Feedback
      </Button>
    );
  return (
    <button type="button" className="underline underline-offset-2" onClick={openFeedback} onPointerEnter={preloadFeedback} aria-haspopup="dialog">
      Feedback
    </button>
  );
}
