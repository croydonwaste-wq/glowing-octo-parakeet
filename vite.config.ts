import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "prompt",
      manifest: {
        name: "Mailroom — email approvals",
        short_name: "Mailroom",
        description: "Review and approve AI-drafted customer replies",
        theme_color: "#0f172a",
        background_color: "#f8fafc",
        display: "standalone",
        icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
      },
      workbox: { navigateFallbackDenylist: [/^\/functions\//] },
    }),
  ],
  test: { environment: "node", include: ["tests/**/*.test.ts"], testTimeout: 30000 },
});
