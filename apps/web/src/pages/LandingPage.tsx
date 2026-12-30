import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { ArrowRight, CheckCircle2, Cpu, Lock, Radio, Zap } from "lucide-react";

export function LandingPage() {
  return (
    <div className="min-h-screen bg-[#101210] text-[#F4F6F0] flex flex-col">
      <header className="border-b border-[#303730] bg-[#191D19]/70">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-3 h-3 rounded-sm bg-[#B8F36B]" />
            <span className="font-semibold tracking-tight">DropLink</span>
          </div>
          <div className="flex items-center gap-3">
            <Link
              to="/pair"
              className="px-3.5 py-1.5 rounded-md text-xs border border-[#303730] text-[#F4F6F0] hover:bg-[#202520]"
            >
              Pair Device
            </Link>
            <Link
              to="/dashboard"
              className="px-3.5 py-1.5 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684]"
            >
              Open App
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl mx-auto w-full px-6 py-20 space-y-24">
        {/* Hero */}
        <motion.section
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35 }}
          className="grid lg:grid-cols-12 gap-10 items-center"
        >
          <div className="lg:col-span-7 space-y-6">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#191D19] border border-[#303730] text-xs font-mono text-[#B8F36B]">
              <Radio className="w-3.5 h-3.5" />
              <span>Web · Windows Desktop · Android</span>
            </div>
            <h1 className="text-4xl sm:text-5xl font-semibold tracking-tight leading-[1.1]">
              One network. Every device. Share without limits.
            </h1>
            <p className="text-base text-[#92998F] max-w-xl leading-relaxed">
              Direct WebRTC DataChannel file transfers between browsers, Windows, and Android—with
              automatic TURN relay, resumable 256 KiB chunking, SHA-256 verification, and optional
              AES-256-GCM cloud fallback.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <Link
                to="/dashboard"
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-md text-sm font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684]"
              >
                <span>Start Sharing</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
              <Link
                to="/pair"
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-md text-sm border border-[#303730] bg-[#191D19] hover:bg-[#202520]"
              >
                Pair via QR Code
              </Link>
            </div>
          </div>

          <div className="lg:col-span-5 bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between text-xs font-mono text-[#92998F] border-b border-[#303730] pb-3">
              <span>TRANSPORT PIPELINE</span>
              <span className="text-[#75D69A]">DTLS 1.2+ ACTIVE</span>
            </div>
            <div className="space-y-2.5">
              {[
                { label: "1. Direct Peer-to-Peer", detail: "WebRTC DataChannel (ordered: true)" },
                { label: "2. TURN Relay Fallback", detail: "coturn ephemeral HMAC credentials" },
                { label: "3. Consented Cloud", detail: "S3 presigned multipart + AES-256-GCM" },
              ].map((step) => (
                <div
                  key={step.label}
                  className="p-3 rounded-lg bg-[#202520] border border-[#303730] flex items-center justify-between"
                >
                  <div>
                    <p className="text-xs font-medium text-[#F4F6F0]">{step.label}</p>
                    <p className="text-[11px] text-[#92998F] mt-0.5">{step.detail}</p>
                  </div>
                  <CheckCircle2 className="w-4 h-4 text-[#B8F36B] shrink-0" />
                </div>
              ))}
            </div>
          </div>
        </motion.section>

        {/* Capabilities */}
        <section className="grid md:grid-cols-3 gap-5">
          {[
            {
              icon: Zap,
              title: "Streaming 256 KiB Chunks",
              body: "Bounded sliding window (max 8 in-flight) with backpressure and resume manifests so multi-GB files never exhaust memory.",
            },
            {
              icon: Lock,
              title: "Zero-Trust Verification",
              body: "Single-use QR/pairing codes, explicit receiver approval, strict chunk boundary checks, and full-file SHA-256 verification.",
            },
            {
              icon: Cpu,
              title: "Native Everywhere",
              body: "React 19 Web app, Tauri 2 + Rust desktop app with system tray, and Kotlin + Jetpack Compose Android client with SAF.",
            },
          ].map((card) => {
            const Icon = card.icon;
            return (
              <div
                key={card.title}
                className="bg-[#191D19] border border-[#303730] rounded-xl p-6 space-y-3"
              >
                <Icon className="w-5 h-5 text-[#B8F36B]" />
                <h2 className="text-base font-semibold">{card.title}</h2>
                <p className="text-xs text-[#92998F] leading-relaxed">{card.body}</p>
              </div>
            );
          })}
        </section>
      </main>
    </div>
  );
}
