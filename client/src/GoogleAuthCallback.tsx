import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "./auth";
import { Spinner } from "./components/ui";

const callbackErrors: Record<string, string> = {
  cancelled: "Google sign-in was cancelled. You can try again or use your email and password.",
  account_link_required: "An account already uses this email. Sign in with that account first; Google sign-in will not link it automatically.",
  not_configured: "Google sign-in is not configured yet. Use email and password or contact the administrator.",
  state_invalid: "This Google sign-in request expired or could not be verified. Please try again.",
  provider_error: "Google could not complete sign-in. Please try again."
};

export function GoogleAuthCallback() {
  const { completeGoogleSignIn } = useAuth();
  const navigate = useNavigate();
  const started = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const params = new URLSearchParams(window.location.hash.slice(1));
    const handoff = params.get("handoff");
    const providerError = params.get("error");
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`);
    if (handoff === null) {
      setError(callbackErrors[providerError ?? ""] ?? "Google sign-in could not be completed. Please try again.");
      return;
    }
    void completeGoogleSignIn(handoff)
      .then(() => navigate("/app/dashboard", { replace: true }))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Google sign-in could not be completed."));
  }, [completeGoogleSignIn, navigate]);

  return <main className="auth-page"><section aria-live="polite" className="auth-form-wrap mx-auto max-w-md">
    {error === null ? <Spinner label="Completing Google sign-in" /> : <>
      <p className="auth-form-error" role="alert">{error}</p>
      <Link className="auth-submit inline-flex items-center justify-center" to="/login">Return to sign in</Link>
    </>}
  </section></main>;
}
