import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In dev the API is proxied, so the session cookie stays same-origin (no CORS headaches).
const backend = process.env.VITE_BACKEND_URL ?? "http://localhost:4000";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": backend,
      "/auth": backend,
      "/admin": backend,
    },
  },
});
