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
  const accentId = `dl-accent-${uid}`;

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
          <linearGradient
            id={accentId}
            x1="18.25"
            y1="15.5"
            x2="18.25"
            y2="23"
            gradientUnits="userSpaceOnUse"
          >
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
          strokeOpacity={connected ? 0.6 : 1}
          strokeWidth="1.25"
        />

        {/* Back layered file sheet */}
        <path
          d="M8.5 21.5V8.5C8.5 7.4 9.4 6.5 10.5 6.5H16.5L19.75 9.75"
          stroke="#9AA297"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Front primary file sheet with folded corner */}
        <path
          d="M12 10.75C12 9.65 12.9 8.75 14 8.75H19.5L24.5 13.75V23.5C24.5 24.6 23.6 25.5 22.5 25.5H14C12.9 25.5 12 24.6 12 23.5V10.75Z"
          fill="#171B17"
          stroke="#F4F6F0"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />

        {/* Lime folded dog-ear corner */}
        <path
          d="M19.5 8.75V12.75C19.5 13.3 19.95 13.75 20.5 13.75H24.5L19.5 8.75Z"
          fill="#B8F36B"
          fillOpacity="0.28"
          stroke="#B8F36B"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />

        {/* File transfer up-arrow inside document */}
        <path
          d="M18.25 22.15V16.45M15.65 18.85L18.25 16.25L20.85 18.85"
          stroke={`url(#${accentId})`}
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>

      {showWordmark && (
        <span className="font-semibold tracking-tight text-sm sm:text-base text-[#F4F6F0]">
          Drop<span className="text-[#B8F36B]">Link</span>
        </span>
      )}
    </span>
  );
}
