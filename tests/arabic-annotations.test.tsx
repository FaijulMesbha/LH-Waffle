/**
 * Arabic reading-aid tests (port of 2026-12-21, 2027-01-01): the parser and
 * the static markup of the run component. Idiom shared with
 * tests/settings-pure.test.ts: node:test + assert/strict, react-dom/server.
 * tsx uses the classic JSX transform — the React global shim below provides
 * it.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AnnotatedText, parseArabicText, type ArabicPart } from "@/components/arabic-annotations";

describe("parseArabicText — tags", () => {
	it("plain text stays text", () => {
		assert.deepEqual(parseArabicText("Hello world"), [{ kind: "text", text: "Hello world" }]);
	});

	it("one tag becomes a run", () => {
		const segs = parseArabicText("Hello [[ar:كتابٌ|kitābun|book]] world");
		assert.equal(segs.length, 3);
		assert.deepEqual(segs[0], { kind: "text", text: "Hello " });
		assert.equal(segs[1]!.kind, "run");
		const parts = (segs[1] as { kind: "run"; parts: ArabicPart[] }).parts;
		assert.deepEqual(parts[0], {
			kind: "token",
			token: { arabic: "كتابٌ", translit: "kitābun", gloss: "book" },
			index: 0,
		});
		assert.deepEqual(segs[2], { kind: "text", text: " world" });
	});

	it("two space-separated tags merge into one run with a gap", () => {
		const segs = parseArabicText("[[ar:الكتابُ|al-kitābu|the book]] [[ar:جديدٌ|jadīdun|new]]");
		assert.equal(segs.length, 1);
		const parts = (segs[0] as { kind: "run"; parts: ArabicPart[] }).parts;
		assert.equal(parts.length, 3);
		assert.deepEqual(parts[1], { kind: "gap", text: " " });
	});

	it("a Latin word between tags splits into two runs", () => {
		const segs = parseArabicText("[[ar:كتابٌ|kitābun|book]] and [[ar:جديدٌ|jadīdun|new]]");
		assert.equal(
			segs.filter((s) => s.kind === "run").length,
			2,
		);
		assert.ok(segs.some((s) => s.kind === "text" && s.text === " and "));
	});

	it("a malformed tag stays text", () => {
		assert.deepEqual(parseArabicText("oops [[ar:كتابٌ|kitābun]] end"), [
			{ kind: "text", text: "oops [[ar:كتابٌ|kitābun]] end" },
		]);
	});
});

describe("parseArabicText — plain runs", () => {
	it("plain Arabic groups into one run", () => {
		const segs = parseArabicText("Hello كتابٌ جديدٌ world");
		assert.deepEqual(segs[0], { kind: "text", text: "Hello " });
		assert.equal(segs[1]!.kind, "run");
		const parts = (segs[1] as { kind: "run"; parts: ArabicPart[] }).parts;
		assert.deepEqual(
			parts.map((p) => p.kind),
			["token", "gap", "token"],
		);
		assert.equal((parts[0] as { kind: "token"; token: { arabic: string } }).token.arabic, "كتابٌ");
		assert.deepEqual(parts[1], { kind: "gap", text: " " });
		assert.deepEqual(segs[2], { kind: "text", text: " world" });
	});

	it("a Latin word between Arabic words splits the runs", () => {
		const segs = parseArabicText("كتاب and جديد");
		assert.equal(
			segs.filter((s) => s.kind === "run").length,
			2,
		);
	});
});

describe("AnnotatedText — static markup", () => {
	it("tagged content renders the run and hides the tag", () => {
		const html = renderToStaticMarkup(<AnnotatedText text="Hello [[ar:كتابٌ|kitābun|book]] world" />);
		assert.ok(html.includes('data-testid="arabic-run"'));
		assert.ok(html.includes('data-testid="arabic-word"'));
		assert.ok(html.includes("كتابٌ"));
		assert.ok(html.includes('role="button"'));
		assert.ok(!html.includes("[[ar:"), "the raw tag never shows");
	});

	it("plain English passes through untouched", () => {
		assert.equal(renderToStaticMarkup(<AnnotatedText text="plain English" />), "plain English");
	});

	it("plain Arabic gets the run and button before any fetch", () => {
		const html = renderToStaticMarkup(<AnnotatedText text="Hello كتابٌ جديدٌ world" />);
		assert.ok(html.includes('data-testid="arabic-run"'));
		assert.ok(html.includes('data-testid="arabic-word"'));
		assert.ok(html.includes('role="button"'));
		assert.ok(!html.includes("[[ar:"));
	});
});

describe("parseTokens — the route's payload parser", () => {
	it("a plain array parses", async () => {
		const { parseTokens } = await import("@/app/api/waffle/arabic/annotate/route");
		assert.deepEqual(parseTokens('[{"arabic":"كتابٌ","translit":"kitābun","gloss":"book"}]'), [
			{ arabic: "كتابٌ", translit: "kitābun", gloss: "book" },
		]);
	});

	it("fences and trailing prose around the array are stripped", async () => {
		const { parseTokens } = await import("@/app/api/waffle/arabic/annotate/route");
		const tokens = parseTokens('```json\n[{"arabic":"ك","translit":"k","gloss":"x"}]\n```\nDone.');
		assert.equal(tokens?.length, 1);
	});

	it("alias keys map onto translit and gloss", async () => {
		const { parseTokens } = await import("@/app/api/waffle/arabic/annotate/route");
		assert.deepEqual(parseTokens('[{"arabic":"ك","transliteration":"k","meaning":"x"}]'), [
			{ arabic: "ك", translit: "k", gloss: "x" },
		]);
	});

	it("garbage is null", async () => {
		const { parseTokens } = await import("@/app/api/waffle/arabic/annotate/route");
		assert.equal(parseTokens("no array here"), null);
		assert.equal(parseTokens('[{"arabic":"ك","translit":""}]'), null);
	});
});

describe("ArabicRun — click resolves once, cache serves reopenings", () => {
	// linkedom mount idiom, same as tests/guest-devices-ui.test.tsx.
	const dom = parseHTML("<html><body></body></html>");
	Object.assign(globalThis, {
		window: dom.window,
		document: dom.document,
		Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement,
		Event: dom.window.Event,
		CustomEvent: dom.window.CustomEvent,
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	let calls = 0;
	const realFetch = globalThis.fetch;
	globalThis.fetch = (async () => {
		calls++;
		return {
			ok: true,
			json: async () => ({ tokens: [{ arabic: "كتابٌ", translit: "kitābun", gloss: "book" }] }),
		};
	}) as unknown as typeof fetch;
	afterEach(() => {
		globalThis.fetch = realFetch;
	});

	it("first click fetches once; reopening costs nothing", async () => {
		const { createRoot } = await import("react-dom/client");
		const { act } = await import("react");
		const host = dom.document.createElement("div");
		dom.document.body.append(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(<AnnotatedText text="كتابٌ" />);
		});
		const button = host.querySelector('[role="button"]');
		assert.ok(button, "the ع button mounts");
		await act(async () => {
			button.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
		});
		assert.equal(calls, 1, "one annotation request for the run");
		assert.ok(host.textContent.includes("kitābun"), "the popover shows the transliteration");
		assert.ok(host.textContent.includes("book"), "the popover shows the meaning");
		await act(async () => {
			button.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
			button.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
		});
		assert.equal(calls, 1, "reopened runs come from the in-memory cache");
		root.unmount();
	});

	it("hovering a source word lights the matching popover row", async () => {
		const { createRoot } = await import("react-dom/client");
		const { act } = await import("react");
		const host = dom.document.createElement("div");
		dom.document.body.append(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(<AnnotatedText text="[[ar:كتابٌ|kitābun|book]]" />);
		});
		const button = host.querySelector('[role="button"]');
		assert.ok(button, "the ع button mounts");
		await act(async () => {
			button.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
		});
		const word = host.querySelector('[data-testid="arabic-word"]');
		assert.ok(word, "the source word mounts");
		await act(async () => {
			word.dispatchEvent(new dom.window.Event("mouseover", { bubbles: true }));
		});
		assert.ok(
			(word.getAttribute("style") ?? "").includes("var(--lh-gold-soft)"),
			"the source word takes the gold highlight",
		);
		const row = host.querySelector('[data-testid="arabic-translit"] span');
		assert.ok(
			(row?.getAttribute("style") ?? "").includes("var(--lh-gold-soft)"),
			"the matching transliteration row lights with it",
		);
		root.unmount();
	});
});

describe("route POST — body validation before any model call", () => {
	const post = async (body: string | null): Promise<number> => {
		const { POST } = await import("@/app/api/waffle/arabic/annotate/route");
		const res = await POST(new Request("http://x", { method: "POST", body: body ?? undefined }));
		return res.status;
	};
	it("non-JSON, empty and oversized bodies are 400", async () => {
		assert.equal(await post("not json"), 400);
		assert.equal(await post(JSON.stringify({})), 400);
		assert.equal(await post(JSON.stringify({ text: "   " })), 400);
		assert.equal(await post(JSON.stringify({ text: "x".repeat(2001) })), 400);
	});
});

describe("mdComponents — annotated block overrides", () => {
	it("td and h1 children route through the parser", async () => {
		const { mdComponents } = await import("@/components/md-blocks");
		const td = renderToStaticMarkup(
			React.createElement(mdComponents.td, { children: "x [[ar:كتابٌ|kitābun|book]] y" }),
		);
		assert.ok(td.includes('data-testid="arabic-run"'), "table cells annotate");
		const h1 = renderToStaticMarkup(React.createElement(mdComponents.h1, { children: "title [[ar:كتابٌ|kitābun|book]]" }));
		assert.ok(h1.includes('data-testid="arabic-run"'), "headings annotate");
		assert.ok(!h1.includes("[[ar:"), "raw tags never show");
	});
});