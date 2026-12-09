"use client";
// Feedback (owner request 2026-12-09: "really NOTICEABLE"): the floating button on every page (Fab: primary, lg,
// bottom-right above the safe area, elevation 3, hidden while any dialog or sheet is open) and the dialog it opens.
// The dialog's code (form, validation, fetch) is loaded on first open or hover, not with the page.
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { Fab } from "@/components/ui/Button";
import { Message } from "@/components/ui/icons";
import { FEEDBACK_EVENT, openFeedback, preloadFeedback } from "./open";

const FeedbackDialog = dynamic(() => import("./FeedbackDialog"), { ssr: false });

export default function Feedback() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener(FEEDBACK_EVENT, on);
    return () => window.removeEventListener(FEEDBACK_EVENT, on);
  }, []);
  return (
    <>
      <Fab onClick={openFeedback} onPointerEnter={preloadFeedback} onFocus={preloadFeedback} aria-label="Send feedback" aria-haspopup="dialog" data-testid="feedback-fab">
        <Message size={18} /> Feedback
      </Fab>
      {open && <FeedbackDialog onClose={() => setOpen(false)} />}
    </>
  );
}
