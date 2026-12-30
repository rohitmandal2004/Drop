import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { KeyRound, Mail } from "lucide-react";
import { droplinkRuntime } from "../lib/droplinkRuntime";
import { isSupabaseConfigured, supabase } from "../lib/supabase";
import { useAppStore } from "../stores/appStore";

function parseJwtSubject(token: string): { sub: string; email: string | null } {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Invalid JWT format");
  const payload = JSON.parse(atob(parts[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as {
    sub?: string;
    email?: string;
  };
  if (!payload.sub) throw new Error("Token missing sub claim");
  return { sub: payload.sub, email: payload.email ?? null };
}

export function AuthPage() {
  const navigate = useNavigate();
  const { setAuth, setStatusBanner } = useAppStore();
  const [mode, setMode] = useState<"signin" | "signup" | "token">(
    isSupabaseConfigured ? "signin" : "token"
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [rawToken, setRawToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === "token") {
        const claims = parseJwtSubject(rawToken.trim());
        setAuth({ token: rawToken.trim(), userId: claims.sub, email: claims.email });
        await droplinkRuntime.bootstrapDeviceAndSignaling();
        navigate("/dashboard");
        return;
      }

      if (!supabase) {
        throw new Error(
          "Supabase Auth is not configured in .env. Switch to Bearer JWT mode or set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY."
        );
      }

      if (mode === "signup") {
        const { data, error: signUpErr } = await supabase.auth.signUp({ email, password });
        if (signUpErr) throw signUpErr;
        if (!data.session) {
          setStatusBanner({
            kind: "info",
            message: "Account created. Check your email to confirm before signing in.",
          });
          setMode("signin");
          return;
        }
        setAuth({
          token: data.session.access_token,
          userId: data.session.user.id,
          email: data.session.user.email ?? email,
        });
      } else {
        const { data, error: signInErr } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (signInErr) throw signInErr;
        setAuth({
          token: data.session.access_token,
          userId: data.session.user.id,
          email: data.session.user.email ?? email,
        });
      }

      await droplinkRuntime.bootstrapDeviceAndSignaling();
      navigate("/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#101210] text-[#F4F6F0] flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#191D19] border border-[#303730] rounded-xl p-6 space-y-6">
        <div>
          <div className="flex items-center gap-2 mb-2">
            <div className="w-2.5 h-2.5 rounded-sm bg-[#B8F36B]" />
            <span className="text-sm font-semibold">DropLink Authentication</span>
          </div>
          <p className="text-xs text-[#92998F]">
            Authenticate your device to register presence and negotiate encrypted transfers.
          </p>
        </div>

        <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#101210] border border-[#303730] text-xs">
          {(["signin", "signup", "token"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setMode(tab)}
              className={`py-1.5 rounded-md font-medium capitalize transition-colors ${
                mode === tab ? "bg-[#202520] text-[#B8F36B]" : "text-[#92998F]"
              }`}
            >
              {tab === "token" ? "JWT Token" : tab === "signup" ? "Sign up" : "Sign in"}
            </button>
          ))}
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {mode === "token" ? (
            <div className="space-y-1.5">
              <label className="text-xs text-[#92998F] flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5" />
                <span>Supabase Access JWT</span>
              </label>
              <textarea
                rows={4}
                required
                value={rawToken}
                onChange={(e) => setRawToken(e.target.value)}
                placeholder="eyJhbGciOiJIUzI1NiIs..."
                className="w-full rounded-md bg-[#101210] border border-[#303730] p-2.5 text-xs font-mono focus:outline-none focus:border-[#B8F36B]"
              />
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <label className="text-xs text-[#92998F] flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5" />
                  <span>Email</span>
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-md bg-[#101210] border border-[#303730] px-3 py-2 text-xs focus:outline-none focus:border-[#B8F36B]"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs text-[#92998F]">Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-md bg-[#101210] border border-[#303730] px-3 py-2 text-xs focus:outline-none focus:border-[#B8F36B]"
                />
              </div>
            </>
          )}

          {error && (
            <div className="p-3 rounded-md bg-[#FF7474]/10 border border-[#FF7474]/40 text-xs text-[#FF7474]">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684] disabled:opacity-50"
          >
            {loading ? "Authenticating..." : "Continue to DropLink"}
          </button>
        </form>
      </div>
    </div>
  );
}
