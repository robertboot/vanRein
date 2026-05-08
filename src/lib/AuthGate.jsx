import { useEffect, useState } from "react";
import { supabase, isSupabaseConfigured } from "./supabase";

export default function AuthGate({ children }) {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState("signin"); // signin | signup
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setLoading(false);
      return;
    }
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_evt, sess) => {
      setSession(sess);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  if (!isSupabaseConfigured) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6" style={{ background: "#1a1816" }}>
        <div className="max-w-md border border-amber-700 bg-amber-950/30 p-6 font-mono text-sm text-amber-200 space-y-3">
          <div className="font-display text-xl text-amber-100">Supabase not configured</div>
          <p>
            Create a <code className="text-amber-100">.env.local</code> file in the project root with:
          </p>
          <pre className="bg-stone-950 text-stone-300 p-3 text-xs overflow-x-auto">{`VITE_SUPABASE_URL=https://YOUR-PROJECT.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR-ANON-KEY`}</pre>
          <p className="text-amber-300/80 text-xs">
            See <code>SUPABASE_SETUP.md</code> for full setup steps. Restart the dev server after adding the file.
          </p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ background: "#1a1816" }}>
        <div className="font-mono text-stone-500 text-sm tracking-widest">LOADING…</div>
      </div>
    );
  }

  if (session) {
    return children;
  }

  const onSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setInfo("");
    setBusy(true);
    try {
      if (mode === "signin") {
        const { error: err } = await supabase.auth.signInWithPassword({ email, password });
        if (err) throw err;
      } else {
        const { error: err } = await supabase.auth.signUp({ email, password });
        if (err) throw err;
        setInfo("Account created. If email confirmation is enabled, check your inbox.");
      }
    } catch (err) {
      setError(err.message || "Authentication failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6" style={{ background: "#1a1816" }}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Ultra&family=IBM+Plex+Mono:wght@400;500;600&display=swap');`}</style>
      <div className="w-full max-w-sm border border-stone-800 bg-stone-950 p-7 space-y-5" style={{ fontFamily: "'IBM Plex Mono', monospace" }}>
        <div className="text-center">
          <div className="text-[10px] tracking-[0.3em] text-stone-500">VAN REIN FARMS</div>
          <h1 className="text-2xl text-stone-100 mt-1" style={{ fontFamily: "'Ultra', serif" }}>Label Studio</h1>
        </div>

        <div className="flex border border-stone-800">
          <button
            type="button"
            onClick={() => { setMode("signin"); setError(""); setInfo(""); }}
            className={`flex-1 uppercase tracking-widest text-xs py-2.5 transition-colors ${mode === "signin" ? "bg-stone-100 text-stone-900" : "text-stone-400 hover:text-stone-200"}`}
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={() => { setMode("signup"); setError(""); setInfo(""); }}
            className={`flex-1 uppercase tracking-widest text-xs py-2.5 transition-colors ${mode === "signup" ? "bg-stone-100 text-stone-900" : "text-stone-400 hover:text-stone-200"}`}
          >
            Sign up
          </button>
        </div>

        <form onSubmit={onSubmit} className="space-y-3">
          <div>
            <label className="text-[10px] tracking-[0.25em] text-stone-500 block mb-1.5">EMAIL</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full bg-transparent border border-stone-700 px-3 py-2.5 text-sm text-stone-100 focus:border-stone-400 outline-none"
            />
          </div>
          <div>
            <label className="text-[10px] tracking-[0.25em] text-stone-500 block mb-1.5">PASSWORD</label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full bg-transparent border border-stone-700 px-3 py-2.5 text-sm text-stone-100 focus:border-stone-400 outline-none"
            />
          </div>

          {error && (
            <div className="border border-red-900 bg-red-950/40 p-3 text-xs text-red-300">{error}</div>
          )}
          {info && (
            <div className="border border-emerald-900 bg-emerald-950/40 p-3 text-xs text-emerald-300">{info}</div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full uppercase tracking-widest text-sm py-3 bg-stone-100 text-stone-900 hover:bg-amber-200 disabled:opacity-50"
          >
            {busy ? "…" : mode === "signin" ? "Sign in" : "Create account"}
          </button>
        </form>
      </div>
    </div>
  );
}
