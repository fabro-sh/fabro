import { ProductProvider } from "@lithos/ui/housing";
import { ProductMark } from "@lithos/ui/product-marks";
import { TooltipProvider } from "@lithos/ui/tooltip";
import type { ReactNode } from "react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { loadLiveData, Unauthorized } from "#data/live.ts";
import "./index.css";

const element = document.getElementById("root");
if (!element) throw new Error("Missing React root element");
const root = createRoot(element);

function render(page: ReactNode) {
	root.render(
		<StrictMode>
			<ProductProvider
				name="Fabro"
				mark={
					<ProductMark product="fabro" className="mx-auto size-10 opacity-80" />
				}
			>
				<TooltipProvider>{page}</TooltipProvider>
			</ProductProvider>
		</StrictMode>,
	);
}

// The data loads before the app: the pages read it as they render, so
// app.tsx is imported only once it is in place.
async function boot() {
	try {
		await loadLiveData();
		const { App } = await import("./app.tsx");
		render(<App />);
	} catch (error) {
		if (error instanceof Unauthorized) {
			const { SignInPage } = await import("#shell/sign-in-page.tsx");
			const config = await fetch("/api/v1/auth/config")
				.then((res) => res.json() as Promise<{ methods: string[] }>)
				.catch(() => ({ methods: ["dev-token"] }));
			render(<SignInPage methods={config.methods} />);
		} else {
			render(
				<main className="p-10 font-mono text-sm">
					Could not load this Fabro server's data: {String(error)}
				</main>,
			);
		}
	}
}

void boot();
