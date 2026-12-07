import { Button } from "@lithos/ui/button";
import { Input } from "@lithos/ui/input";
import { ProductMark } from "@lithos/ui/product-marks";
import type { FormEvent, ReactNode } from "react";
import { useState } from "react";

/**
 * Shown instead of the app when the server has no session for this browser.
 * Signs in with the same browser session as the v1 UI: the dev token form
 * posts to /auth/login/dev-token, and GitHub goes through /auth/login/github.
 */
export function SignInPage({ methods }: SignInPageProps): ReactNode {
	const [token, setToken] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		setError(null);
		const res = await fetch("/auth/login/dev-token", {
			method: "POST",
			credentials: "same-origin",
			headers: {
				"content-type": "application/json",
				accept: "application/json",
			},
			body: JSON.stringify({ token: token.trim() }),
		});
		if (res.ok) {
			window.location.reload();
			return;
		}
		setBusy(false);
		setError(
			res.status === 401
				? "That dev token is not valid."
				: `Sign-in failed (${res.status}).`,
		);
	};

	return (
		<main className="flex min-h-svh items-center justify-center bg-background p-6">
			<div className="w-full max-w-sm space-y-6">
				<div className="space-y-3 text-center">
					<ProductMark product="fabro" className="mx-auto size-10" />
					<h1 className="font-heading text-2xl">Sign in to Fabro</h1>
					<p className="text-muted-foreground text-sm">
						This server needs a session to show its workflows and runs.
					</p>
				</div>
				{methods.includes("dev-token") && (
					<form onSubmit={submit} className="space-y-3">
						<label htmlFor="dev-token" className="sr-only">
							Dev token
						</label>
						<Input
							variant="field"
							id="dev-token"
							type="password"
							autoComplete="off"
							placeholder="Paste the dev token"
							className="w-full"
							value={token}
							onChange={(e) => setToken(e.target.value)}
						/>
						<Button
							type="submit"
							className="w-full"
							disabled={busy || token.trim() === ""}
						>
							Sign in with dev token
						</Button>
					</form>
				)}
				{methods.includes("github") && (
					<Button asChild variant="outline" className="w-full">
						<a href="/auth/login/github">Sign in with GitHub</a>
					</Button>
				)}
				{error && (
					<p role="alert" className="text-center text-destructive text-sm">
						{error}
					</p>
				)}
			</div>
		</main>
	);
}

interface SignInPageProps {
	/** the server's enabled sign-in methods, from /api/v1/auth/config */
	readonly methods: readonly string[];
}
