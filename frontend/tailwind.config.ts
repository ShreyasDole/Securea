import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./lib/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        brand: {
          50: "#EFF5FF",
          100: "#DCE9FF",
          200: "#B9D1FF",
          300: "#8DB3FF",
          400: "#5C8DFF",
          500: "#2F6BFF",
          600: "#1F55E6",
          700: "#1A44B8",
        },
        ink: { DEFAULT: "#0B1220", 2: "#3B4658", 3: "#6B7588", 4: "#9AA3B2" },
        canvas: "#F4F5F8",
        line: "#E6E8EE",
      },
      fontFamily: { sans: ["var(--font-funnel)", "ui-sans-serif", "system-ui", "sans-serif"] },
      boxShadow: {
        card: "0 1px 2px rgba(16,24,40,.04), 0 12px 40px -12px rgba(16,24,40,.10)",
        float: "0 2px 4px rgba(16,24,40,.04), 0 24px 64px -16px rgba(31,85,230,.18)",
        chip: "0 1px 2px rgba(16,24,40,.05)",
        glow: "0 8px 24px -6px rgba(47,107,255,.55)",
      },
      keyframes: {
        rise: { from: { opacity: "0", transform: "translateY(10px)" }, to: { opacity: "1", transform: "none" } },
        floaty: { "0%,100%": { transform: "translateY(0)" }, "50%": { transform: "translateY(-6px)" } },
        dotpulse: { "0%,100%": { opacity: ".55" }, "50%": { opacity: "1" } },
      },
      animation: {
        rise: "rise .35s ease-out both",
        floaty: "floaty 5s ease-in-out infinite",
        dotpulse: "dotpulse 4s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};

export default config;
