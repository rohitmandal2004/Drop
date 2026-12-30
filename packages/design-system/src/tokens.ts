export const droplinkColors = {
  background: "#101210",
  secondary: "#191D19",
  card: "#202520",
  cardHover: "#262C26",
  primary: "#B8F36B",
  primaryHover: "#C7F684",
  primaryMuted: "rgba(184, 243, 107, 0.14)",
  text: "#F4F6F0",
  muted: "#92998F",
  border: "#303730",
  borderSubtle: "#252B25",
  success: "#75D69A",
  successMuted: "rgba(117, 214, 154, 0.14)",
  error: "#FF7474",
  errorMuted: "rgba(255, 116, 116, 0.14)",
  warning: "#E8C568",
} as const;

export const droplinkTypography = {
  fontSans: '"Inter", "Segoe UI", system-ui, -apple-system, sans-serif',
  fontMono: '"JetBrains Mono", "Cascadia Code", ui-monospace, monospace',
} as const;

export const droplinkRadii = {
  sm: "6px",
  md: "10px",
  lg: "14px",
  xl: "18px",
  full: "9999px",
} as const;

export const droplinkCssVariables: Record<string, string> = {
  "--dl-bg": droplinkColors.background,
  "--dl-secondary": droplinkColors.secondary,
  "--dl-card": droplinkColors.card,
  "--dl-primary": droplinkColors.primary,
  "--dl-text": droplinkColors.text,
  "--dl-muted": droplinkColors.muted,
  "--dl-border": droplinkColors.border,
  "--dl-success": droplinkColors.success,
  "--dl-error": droplinkColors.error,
};

export type DropLinkColorToken = keyof typeof droplinkColors;
