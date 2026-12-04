import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The Fabro server the dev server sends /api/ and /auth/ to.
const fabroServer = process.env["FABRO_SERVER"] ?? "http://127.0.0.1:32276";

export default defineConfig({
	// The Fabro server serves the build under /v2/ ([server.web] v2_dir).
	base: "/v2/",
	plugins: [react(), tailwindcss()],
	resolve: {
		// One copy of React and Pierre across the app and @lithos/ui.
		dedupe: ["react", "react-dom", "@pierre/diffs", "@pierre/trees"],
	},
	server: {
		host: "127.0.0.1",
		port: 5202,
		proxy: {
			"/api": fabroServer,
			"/auth": fabroServer,
			"/images": fabroServer,
		},
	},
});
