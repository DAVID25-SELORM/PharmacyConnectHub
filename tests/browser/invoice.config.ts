import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  plugins: [react(), tailwind()],
  resolve: {
    alias: [
      { find: "@/integrations/supabase/client", replacement: here("./invoice-supabase.ts") },
      { find: "@/hooks/use-session", replacement: here("./orders-session.ts") },
      { find: "@", replacement: here("../../src") },
    ],
  },
});
