# fabro-web-v2

The second Fabro web UI, built on `@lithos/ui` (`lib/packages/lithos-ui`). Every Fabro build embeds a production build of it, made by `cargo dev spa refresh` alongside the main web UI, and serves it under `/v2/`. It reads and changes runs through the server's `/api/v1` with the browser session of the main web UI.

## Develop

`bun run dev` serves the app at `http://127.0.0.1:5202/v2/` and sends `/api` and `/auth` to the server at `FABRO_SERVER` (default `http://127.0.0.1:32276`). The server redirects `/auth/*` to its canonical origin, so signing in through the dev server needs `[server.web] url = "http://127.0.0.1:5202"`.

## Checks

`bun run typecheck`, `bun run lint`, and `bun run check:adoption`, which checks the app's source against `@lithos/ui`.
