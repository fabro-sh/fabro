# fabro-web-v2

The second Fabro web UI, built on `@lithos/ui` (`lib/packages/lithos-ui`). A Fabro server serves a build of it under `/v2/` when `[server.web] v2_dir` names the build's directory. It reads and changes runs through the server's `/api/v1` with the browser session of the main web UI.

## Build

```sh
bun install                    # at the repository root
cd apps/fabro-web-v2
bun run build:ui               # compiles @lithos/ui to its dist/
bun run typecheck
bunx vite build --outDir /srv/fabro/v2 --emptyOutDir
```

```toml
[server.web]
v2_dir = "/srv/fabro/v2"
```

`bun run dev` serves the app at `http://127.0.0.1:5202/v2/` and sends `/api` and `/auth` to the server at `FABRO_SERVER` (default `http://127.0.0.1:32276`). The server redirects `/auth/*` to its canonical origin, so signing in through the dev server needs `[server.web] url = "http://127.0.0.1:5202"`.

## Checks

`bun run typecheck`, `bun run lint`, and `bun run check:adoption`, which checks the app's source against `@lithos/ui`.
