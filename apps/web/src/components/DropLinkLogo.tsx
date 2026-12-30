import { useId } from "react";

interface DropLinkLogoProps {
  size?: number;
  connected?: boolean;
  showWordmark?: boolean;
  className?: string;
}

export function DropLinkLogo({
  size = 28,
  connected = false,
  showWordmark = true,
  className = "",
}: DropLinkLogoProps) {
  const uid = useId();
  const bgId = `dl-bg-${uid}`;
  const dropId = `dl-drop-${uid}`;

  return (
    <span className={`inline-flex items-center gap-2.5 select-none ${className}`}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <defs>
          <linearGradient id={bgId} x1="16" y1="1" x2="16" y2="31" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#232923" />
            <stop offset="100%" stopColor="#141714" />
          </linearGradient>
          <linearGradient id={dropId} x1="16" y1="10" x2="16" y2="21.5" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#DBFFA6" />
            <stop offset="55%" stopColor="#B8F36B" />
            <stop offset="100%" stopColor="#8FD43A" />
          </linearGradient>
        </defs>

        <rect
          x="1"
          y="1"
          width="30"
          height="30"
          rx="8"
          fill={`url(#${bgId})`}
          stroke={connected ? "#B8F36B" : "#303730"}
          strokeOpacity={connected ? 0.55 : 1}
          strokeWidth="1.25"
        />

        {/* Left peer link arc (local device) */}
        <path
          d="M12.25 10.25H9.75A5.75 5.75 0 0 0 9.75 21.75H12.25"
          stroke="#F4F6F0"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Right peer link arc (remote device) */}
        <path
          d="M19.75 10.25H22.25A5.75 5.75 0 0 1 22.25 21.75H19.75"
          stroke="#B8F36B"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Center drop packet bridging the peer link */}
        <path
          d="M16 10.2C16 10.2 19.4 14.5 19.4 17.8A3.4 3.4 0 1 1 12.6 17.8C12.6 14.5 16 10.2 16 10.2Z"
          fill={`url(#${dropId})`}
        />
        <circle cx="16" cy="17.8" r="1.15" fill="#151815" />
      </svg>

      {showWordmark && (
        <span className="font-semibold tracking-tight text-sm sm:text-base text-[#F4F6F0]">
          Drop<span className="text-[#B8F36B]">Link</span>
        </span>
      )}
    </span>
  );
}
