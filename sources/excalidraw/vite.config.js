import react from "@vitejs/plugin-react";

export default {
  plugins: [react()],
  base: "./",
  build: { outDir: "out", emptyOutDir: true, chunkSizeWarningLimit: 4000, assetsInlineLimit: 0 },
  define: { "process.env.IS_PREACT": "false" },
};
