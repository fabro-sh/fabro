# @lithos/ui

The Lithos React components and design tokens that Fabro's web UI uses: the app shell and sidebar, letterheads and tab bands, item lists and run lists, the run graph, the changes and diff viewers, menus, filters, the command dialog, buttons and fields, and the styles behind them.

## Use

```sh
bun run --cwd lib/packages/lithos-ui build   # compiles src/ to dist/, which the exports point at
```

```json
{ "dependencies": { "@lithos/ui": "workspace:*" } }
```

```css
@import "@lithos/ui/tailwind.css";
```

`bun lib/packages/lithos-ui/scripts/check-ui-adoption.ts <app root>` checks an app's source for what it should take from this package instead: local copies of its components, hooks, and helpers, native controls, local tablists and breadcrumbs, underlined link classes, copied style values, and `hashchange` listeners. It reads what the package exports from `package.json` and `src/`, so new modules need no change to the check. The app's `ui-adoption.json` lists the native controls and local tablists it keeps on purpose, each with a reason.
