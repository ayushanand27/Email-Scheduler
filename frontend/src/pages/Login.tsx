import { useState, type FormEvent } from "react";
import { api } from "../lib/api";

const FIELD =
  "h-14 w-full rounded-xl bg-[#f4f6f6] px-5 text-base text-slate-800 outline-none placeholder:text-slate-500 focus:ring-2 focus:ring-brand-500/30";

/** Login page: one button that starts the Google OAuth flow on the server. */
export default function Login() {
  const failed = new URLSearchParams(window.location.search).get("error");
  const [notice, setNotice] = useState("");

  // Only Google sign-in is wired to the backend. The email form is part of the design;
  // submitting it explains that instead of pretending to log in.
  const onEmailSubmit = (e: FormEvent) => {
    e.preventDefault();
    setNotice("Email sign-in is not enabled in this demo. Please continue with Google.");
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-white p-4">
      <div className="w-full max-w-[500px] rounded-2xl border border-slate-200 px-10 py-12 sm:px-14">
        <h1 className="text-center text-4xl font-bold tracking-tight text-slate-900">Login</h1>

        {failed && (
          <p role="alert" className="mt-4 text-center text-sm text-red-600">
            Sign-in failed. Please try again.
          </p>
        )}

        <a
          href={api.googleLoginUrl()}
          className="mt-8 flex h-12 w-full items-center justify-center gap-3 rounded-xl bg-[#e6f6ec] text-base font-medium text-slate-900 transition hover:bg-[#d6efe0]"
        >
          <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
            <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.9 2.4 30.4 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.5 17.7 9.5 24 9.5z" />
            <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.6 5.9c4.4-4.1 7-10.1 7-17.6z" />
            <path fill="#FBBC05" d="M10.5 28.7a14.5 14.5 0 0 1 0-9.4l-7.9-6.1a24 24 0 0 0 0 21.6l7.9-6.1z" />
            <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.6-5.9c-2.1 1.4-4.9 2.3-8.3 2.3-6.3 0-11.6-4-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z" />
          </svg>
          Login with Google
        </a>

        <div className="my-6 flex items-center gap-4 text-sm tracking-wide text-slate-400">
          <span className="h-px flex-1 bg-slate-200" />
          or sign up through email
          <span className="h-px flex-1 bg-slate-200" />
        </div>

        <form onSubmit={onEmailSubmit} className="flex flex-col gap-3">
          <input type="email" placeholder="Email ID" aria-label="Email ID" className={FIELD} />
          <input type="password" placeholder="Password" aria-label="Password" className={FIELD} />
          {notice && (
            <p role="status" className="text-sm text-slate-500">
              {notice}
            </p>
          )}
          <button
            type="submit"
            className="mt-4 h-12 w-full rounded-xl bg-brand-500 text-base font-medium text-white transition hover:bg-brand-600"
          >
            Login
          </button>
        </form>
      </div>
    </main>
  );
}
