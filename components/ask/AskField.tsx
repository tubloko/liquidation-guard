"use client";
// The question form: the field, suggestion chips (empty panel only), "Use this wallet" (off by default, per question)
// and the Ask button. Enter sends, Shift+Enter starts a new line.
import { forwardRef } from "react";
import { Button } from "@/components/ui/Button";
import { ChipButton, TextArea } from "@/components/ui/primitives";
import { Sparkle, Spinner } from "@/components/ui/icons";
import { QUESTION_MAX } from "@/lib/ask/shared";
import { ASK_PLACEHOLDER } from "./copy";

interface Props {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  busy: boolean;
  chips: string[];
  /** A wallet is on screen: the consent box is shown. */
  wallet: boolean;
  consent: boolean;
  onConsent: (v: boolean) => void;
  /** Kamino positions the wallet has (the consent line says what goes with the question). */
  positions: number;
}

const AskField = forwardRef<HTMLTextAreaElement, Props>(function AskField({ value, onChange, onSubmit, busy, chips, wallet, consent, onConsent, positions }, ref) {
  return (
    <form
      className="flex flex-col gap-3"
      data-ask="field"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && value.trim()) onSubmit();
      }}
    >
      {chips.length > 0 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Suggested questions" data-ask="chips">
          {chips.map((c) => (
            <ChipButton key={c} type="button" onClick={() => onChange(c)}>
              {c}
            </ChipButton>
          ))}
        </div>
      )}
      <label htmlFor="ask-q" className="sr-only">
        Your question
      </label>
      <TextArea
        ref={ref}
        id="ask-q"
        rows={3}
        maxLength={QUESTION_MAX}
        value={value}
        placeholder={ASK_PLACEHOLDER}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (!busy && value.trim()) onSubmit();
          }
        }}
        className="text-[13px]"
      />
      {wallet && (
        <label className="flex items-start gap-2 text-[13px]" data-ask="consent">
          <input type="checkbox" className="mt-0.5" checked={consent} onChange={(e) => onConsent(e.target.checked)} />
          <span>
            Use this wallet{" "}
            <span className="text-muted">{positions ? `(its ${positions === 1 ? "Kamino position goes" : `${positions} Kamino positions go`} with this question)` : "(no Kamino position to read)"}</span>
          </span>
        </label>
      )}
      <div className="flex items-center justify-between gap-3">
        <span className="num text-[11px] text-muted" aria-hidden>
          {value.length} / {QUESTION_MAX}
        </span>
        <Button type="submit" variant="primary" disabled={busy || !value.trim()} data-ask="send">
          {busy ? <Spinner size={14} /> : <Sparkle size={14} />} Ask
        </Button>
      </div>
    </form>
  );
});
export default AskField;
