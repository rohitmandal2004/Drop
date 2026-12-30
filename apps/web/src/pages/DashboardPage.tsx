import { useState, type DragEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Download, Laptop, QrCode, Send, UploadCloud } from "lucide-react";
import { formatBytes } from "@droplink/design-system";
import { TransferCard } from "../components/TransferCard";
import { droplinkRuntime } from "../lib/droplinkRuntime";
import { useAppStore } from "../stores/appStore";

export function DashboardPage() {
  const navigate = useNavigate();
  const { devices, activeTransfers, transferHistory, activeSession } = useAppStore();
  const [dragging, setDragging] = useState(false);

  const transferList = Object.values(activeTransfers);
  const completedBytes = transferHistory
    .filter((t) => t.status === "completed")
    .reduce((acc, t) => acc + t.totalBytes, 0);

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    void droplinkRuntime.sendFilesToSession(files);
    navigate("/transfers");
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Dashboard</h1>
          <p className="text-xs text-[#92998F] mt-1">
            Monitor device presence, launch transfers, and verify transport health.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to="/send"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-semibold bg-[#B8F36B] text-[#101210] hover:bg-[#C7F684]"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Quick Send</span>
          </Link>
          <Link
            to="/receive"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs border border-[#303730] bg-[#191D19] hover:bg-[#202520]"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Quick Receive</span>
          </Link>
          <Link
            to="/pair"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs border border-[#303730] bg-[#191D19] hover:bg-[#202520]"
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>Pair Device</span>
          </Link>
        </div>
      </div>

      {/* Stats */}
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: "Connected Devices", value: `${devices.filter((d) => d.online).length} / ${devices.length}` },
          { label: "Active Transfers", value: String(transferList.filter((t) => t.status === "active").length) },
          { label: "Session Status", value: activeSession?.status ?? "Idle" },
          { label: "Transferred Total", value: formatBytes(completedBytes) },
        ].map((stat) => (
          <div key={stat.label} className="bg-[#191D19] border border-[#303730] rounded-lg p-4">
            <p className="text-xs text-[#92998F]">{stat.label}</p>
            <p className="text-lg font-semibold mt-1 tabular-nums">{stat.value}</p>
          </div>
        ))}
      </div>

      {/* Drag & Drop Quick Upload */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
          dragging
            ? "border-[#B8F36B] bg-[#B8F36B]/5"
            : "border-[#303730] bg-[#191D19]"
        }`}
      >
        <UploadCloud className="w-7 h-7 text-[#B8F36B] mx-auto mb-2" />
        <p className="text-sm font-medium">Drop files here to send immediately</p>
        <p className="text-xs text-[#92998F] mt-1">
          Routes via P2P DataChannel when paired, or requests consent for encrypted Cloud Fallback.
        </p>
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        {/* Connected Devices */}
        <section className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Registered Devices</h2>
            <Link to="/devices" className="text-xs text-[#B8F36B] hover:underline">
              Manage
            </Link>
          </div>
          {devices.length === 0 ? (
            <p className="text-xs text-[#92998F]">No devices registered yet.</p>
          ) : (
            <div className="space-y-2">
              {devices.map((dev) => (
                <div
                  key={dev.id}
                  className="flex items-center justify-between p-3 rounded-lg bg-[#202520] border border-[#303730]"
                >
                  <div className="flex items-center gap-3">
                    <Laptop className="w-4 h-4 text-[#92998F]" />
                    <div>
                      <p className="text-xs font-medium">{dev.name}</p>
                      <p className="text-[11px] text-[#92998F] uppercase font-mono">
                        {dev.platform}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`text-[11px] font-mono px-2 py-0.5 rounded border ${
                      dev.online
                        ? "border-[#75D69A]/40 text-[#75D69A]"
                        : "border-[#303730] text-[#92998F]"
                    }`}
                  >
                    {dev.online ? "ONLINE" : "OFFLINE"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Active & Recent Activity */}
        <section className="bg-[#191D19] border border-[#303730] rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Active Transfers &amp; Recent Activity</h2>
            <Link to="/transfers" className="text-xs text-[#B8F36B] hover:underline">
              View all
            </Link>
          </div>
          {transferList.length === 0 && transferHistory.length === 0 ? (
            <p className="text-xs text-[#92998F]">No recent transfers recorded.</p>
          ) : (
            <div className="space-y-3">
              {transferList.slice(0, 3).map((tr) => (
                <TransferCard key={tr.transferId} transfer={tr} />
              ))}
              {transferList.length === 0 &&
                transferHistory.slice(0, 4).map((hist) => (
                  <div
                    key={hist.id}
                    className="p-3 rounded-lg bg-[#202520] border border-[#303730] flex items-center justify-between text-xs"
                  >
                    <span className="truncate font-medium">
                      {hist.files[0]?.name ?? `Transfer ${hist.id.slice(0, 8)}`}
                    </span>
                    <span className="font-mono text-[#92998F]">
                      {hist.transportMode.toUpperCase()} · {hist.status}
                    </span>
                  </div>
                ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
