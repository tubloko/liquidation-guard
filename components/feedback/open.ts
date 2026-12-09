// Opens the Feedback dialog from anywhere (the floating button, the header and footer links): one window event that
// components/feedback/Feedback.tsx listens for. Tiny on purpose: the dialog itself is loaded on first open.
export const FEEDBACK_EVENT = "lg:feedback-open";
export const openFeedback = () => window.dispatchEvent(new Event(FEEDBACK_EVENT));
/** Starts loading the dialog's code (pointer over or focus on a trigger), so the first open feels instant. */
export const preloadFeedback = () => void import("./FeedbackDialog");
