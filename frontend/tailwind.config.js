/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: { extend: { fontFamily: { sans: ["Inter", "ui-sans-serif", "system-ui", "sans-serif"] }, colors: { brand: { 50: "#e8f7ee", 100: "#d3f0df", 500: "#00a63e", 600: "#008f35", 700: "#006e29" } } } },
  plugins: [],
};
