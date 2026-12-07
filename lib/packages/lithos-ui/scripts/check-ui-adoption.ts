#!/usr/bin/env bun
import path from "node:path";
import ts from "typescript";
import { z } from "zod";

// Checks an app's source for what it should take from @lithos/ui instead:
// local copies of the package's components, hooks, and helpers, native
// controls, local tablists and breadcrumbs, underlined link classes, copies
// of shared style values, and hashchange listeners. It reads the package's
// own source, so a new export is checked without changes here.
//
// Pass the app's root. The app's ui-adoption.json lists the native controls
// and local tablists it keeps on purpose, each with its reason.
const appRoot = process.argv[2];
if (appRoot === undefined) {
	console.error("Usage: bun check-ui-adoption.ts <app root>");
	process.exit(2);
}
const root = path.resolve(appRoot);
const config = z
	.object({
		nativeControls: z
			.array(
				z.object({
					file: z.string(),
					element: z.enum(["button", "input", "textarea", "select"]),
					type: z.string().optional(),
					count: z.number().int().positive(),
					reason: z.string().min(1),
				}),
			)
			.default([]),
		localTablists: z
			.array(z.object({ file: z.string(), reason: z.string().min(1) }))
			.default([]),
	})
	.parse(
		(await Bun.file(path.join(root, "ui-adoption.json")).exists())
			? await Bun.file(path.join(root, "ui-adoption.json")).json()
			: {},
	);
const controlKey = (file: string, element: string, type: string | undefined) =>
	`${file}:<${element}${type === undefined ? "" : ` type="${type}"`}>`;
const exceptions = new Map<string, number>();
const failures: string[] = [];
for (const control of config.nativeControls) {
	const key = controlKey(control.file, control.element, control.type);
	if (exceptions.has(key))
		failures.push(`ui-adoption.json: ${key} is listed more than once`);
	exceptions.set(key, control.count);
}
const localTablists = new Set(config.localTablists.map((tab) => tab.file));

// What the package exports: each component, hook, and helper by the module
// that exports it, and each shared style string by its name. Only modules in
// package.json's exports count, since an app can import nothing else.
const packageRoot = path.join(import.meta.dir, "..");
const packageExports = z
	.record(z.string(), z.union([z.string(), z.object({ import: z.string() })]))
	.parse((await Bun.file(path.join(packageRoot, "package.json")).json()).exports);
const sharedExports = new Map<string, string>();
const sharedStrings = new Map<string, string>();
for (const [entry, target] of Object.entries(packageExports)) {
	if (typeof target === "string") continue;
	const name = path.basename(target.import, ".js");
	const module = `@lithos/ui/${entry.slice(2)}`;
	const tsx = `src/${name}.tsx`;
	const file = (await Bun.file(path.join(packageRoot, tsx)).exists())
		? tsx
		: `src/${name}.ts`;
	const source = ts.createSourceFile(
		file,
		await Bun.file(path.join(packageRoot, file)).text(),
		ts.ScriptTarget.Latest,
		true,
	);
	for (const statement of source.statements) {
		const exported =
			ts.canHaveModifiers(statement) &&
			ts
				.getModifiers(statement)
				?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
		if (
			ts.isExportDeclaration(statement) &&
			!statement.isTypeOnly &&
			statement.moduleSpecifier === undefined &&
			statement.exportClause !== undefined &&
			ts.isNamedExports(statement.exportClause)
		)
			for (const element of statement.exportClause.elements)
				if (!element.isTypeOnly) sharedExports.set(element.name.text, module);
		if (!exported) continue;
		if (
			(ts.isFunctionDeclaration(statement) ||
				ts.isClassDeclaration(statement)) &&
			statement.name !== undefined
		)
			sharedExports.set(statement.name.text, module);
		if (ts.isVariableStatement(statement))
			for (const declaration of statement.declarationList.declarations) {
				if (!ts.isIdentifier(declaration.name)) continue;
				const name = declaration.name.text;
				if (
					declaration.initializer !== undefined &&
					ts.isStringLiteral(declaration.initializer)
				) {
					if (module === "@lithos/ui/styles")
						sharedStrings.set(declaration.initializer.text, name);
				} else sharedExports.set(name, module);
			}
	}
}

const seen = new Map<string, number>();
let adopted = 0;
for await (const file of new Bun.Glob("src/**/*.{ts,tsx}").scan({
	cwd: root,
})) {
	if (/\.test\.tsx?$/.test(file)) continue;
	const source = ts.createSourceFile(
		file,
		await Bun.file(path.join(root, file)).text(),
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.TSX,
	);
	const at = (node: ts.Node) =>
		`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
	// Names this file imports from @lithos/ui, to count the shared components it renders.
	const imported = new Set<string>();
	function visit(node: ts.Node) {
		const localName =
			ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)
				? node.name
				: ts.isVariableDeclaration(node) &&
						ts.isIdentifier(node.name) &&
						node.initializer !== undefined &&
						(ts.isArrowFunction(node.initializer) ||
							ts.isFunctionExpression(node.initializer))
					? node.name
					: undefined;
		const shared =
			localName === undefined ? undefined : sharedExports.get(localName.text);
		if (localName !== undefined && shared !== undefined)
			failures.push(
				`${at(node)}: import ${localName.text} from ${shared} instead of defining a local copy`,
			);
		if (
			ts.isImportDeclaration(node) &&
			ts.isStringLiteral(node.moduleSpecifier)
		) {
			const module = node.moduleSpecifier.text;
			if (module.startsWith("@lithos/ui/")) {
				const clause = node.importClause;
				if (clause?.name !== undefined) imported.add(clause.name.text);
				if (
					clause?.namedBindings !== undefined &&
					ts.isNamedImports(clause.namedBindings)
				)
					for (const element of clause.namedBindings.elements)
						imported.add(element.name.text);
			}
			if (module.includes("components/ui/") || module === "@/lib/utils")
				failures.push(
					`${at(node)}: use @lithos/ui instead of the local UI module ${module}`,
				);
		}
		if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
			const tag = node.tagName.getText(source);
			if (imported.has(tag.split(".")[0] ?? "")) adopted++;
			const stringAttribute = (name: string) => {
				const attribute = node.attributes.properties.find(
					(attr) => ts.isJsxAttribute(attr) && attr.name.getText(source) === name,
				);
				return attribute !== undefined &&
					ts.isJsxAttribute(attribute) &&
					attribute.initializer !== undefined &&
					ts.isStringLiteral(attribute.initializer)
					? attribute.initializer.text
					: undefined;
			};
			if (stringAttribute("aria-label") === "Breadcrumb")
				failures.push(
					`${at(node)}: use Letterhead from @lithos/ui/letterhead instead of a local breadcrumb`,
				);
			if (stringAttribute("role") === "tablist" && !localTablists.has(file))
				failures.push(
					`${at(node)}: use TabBand from @lithos/ui/tab-band instead of a local tablist`,
				);
			if (["button", "input", "textarea", "select"].includes(tag)) {
				const key = controlKey(file, tag, stringAttribute("type"));
				if (!exceptions.has(key))
					failures.push(`${at(node)}: use a shared control instead of <${tag}>`);
				seen.set(key, (seen.get(key) ?? 0) + 1);
			}
		}
		if (ts.isStringLiteral(node)) {
			const tokens = new Set(node.text.split(/\s+/));
			if (tokens.has("underline") && tokens.has("decoration-rule"))
				failures.push(
					`${at(node)}: use TextLink from @lithos/ui/text-link instead of an underlined link class`,
				);
			if (node.text === "hashchange")
				failures.push(
					`${at(node)}: read the hash with useHash from @lithos/ui/hash-route instead of listening for hashchange`,
				);
			const match = [...sharedStrings].find(([value]) =>
				value.split(" ").every((token) => tokens.has(token)),
			);
			if (match)
				failures.push(
					`${at(node)}: import ${match[1]} from @lithos/ui/styles instead of copying it`,
				);
		}
		ts.forEachChild(node, visit);
	}
	visit(source);
}
for (const [key, count] of exceptions)
	if (seen.get(key) !== count)
		failures.push(
			`ui-adoption.json: ${key} expects ${count}, found ${seen.get(key) ?? 0}; review the exception`,
		);
if (failures.length > 0) {
	console.error(failures.join("\n"));
	process.exit(1);
}
console.log(
	`${adopted} shared component uses; ${exceptions.size} documented native exceptions. No local copies, obsolete UI imports, or copied shared style values.`,
);
