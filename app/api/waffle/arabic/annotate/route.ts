/**
 * ARABIC ANNOTATION FALLBACK (owner, 2026-12-21; ported 2027-01-01): plain
 * (untagged) Arabic in reading prose resolves on first click through here —
 * one sentence in, word-by-word JSON out. CACHE RULE (owner, hard): the
 * request carries ONLY the system instruction and the sentence; never the
 * conversation, so the session's prompt cache stays intact. The client
 * caches the answer per run text, so repeat clicks cost nothing.
 */
import { contentText, normalizeContext, type Message } from "@earendil-works/pi-ai";
import { piEngineForSpec } from "@/src/agent/models.ts";
import { resolveRoleSpec } from "@/src/core/settings-resolution.ts";
import { stores } from "@/src/server/stores.ts";

export const dynamic = "force-dynamic";

const SYSTEM =
	'You transliterate and gloss Arabic text word by word. Reply with ONLY a JSON array and nothing else — no markdown fences, no prose. Each element is one Arabic word in reading order: {"arabic":"<word as written>","translit":"<Latin transliteration with diacritics>","gloss":"<short English meaning>"}. ';

type Token = { arabic: string; translit: string; gloss: string };

function str(v: unknown): string | null {
	return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Fences off, first `[` to last `]`, strict shape — null when unusable.
 *  Exported for tests (the POST path needs a live model). */
export function parseTokens(raw: string): Token[] | null {
	let s = raw.trim();
	if (s.startsWith("```")) s = s.replace(/^```[a-zA-Z]*\n?/, "").replace(/\n?```$/, "");
	const a = s.indexOf("[");
	const b = s.lastIndexOf("]");
	if (a < 0 || b <= a) return null;
	try {
		const list: unknown = JSON.parse(s.slice(a, b + 1));
		if (!Array.isArray(list) || list.length === 0) return null;
		const out: Token[] = [];
		for (const entry of list) {
			if (typeof entry !== "object" || entry === null) return null;
			const e = entry as Record<string, unknown>;
			const arabic = str(e.arabic);
			const translit = str(e.translit ?? e.transliteration);
			const gloss = str(e.gloss ?? e.meaning);
			if (!arabic || !translit || !gloss) return null;
			out.push({ arabic, translit, gloss });
		}
		return out;
	} catch {
		return null;
	}
}

export async function POST(req: Request): Promise<Response> {
	try {
		let body: unknown;
		try {
			body = await req.json();
		} catch {
			return Response.json({ error: "Body is not JSON" }, { status: 400 });
		}
		if (typeof body !== "object" || body === null)
			return Response.json({ error: "Body is not an object" }, { status: 400 });
		const text = (body as { text?: unknown }).text;
		if (typeof text !== "string" || !text.trim())
			return Response.json({ error: "Missing text" }, { status: 400 });
		if (text.length > 2000) return Response.json({ error: "Text too long" }, { status: 400 });

		const spec = resolveRoleSpec("extractor", stores.settingsStore.readSettings());
		if (!spec) return Response.json({ error: "No model configured" }, { status: 503 });
		const engine = piEngineForSpec(spec);

		const messages: Message[] = [
			{ role: "system", content: [{ type: "text", text: SYSTEM }], timestamp: Date.now() },
			{ role: "user", content: [{ type: "text", text }], timestamp: Date.now() },
		];
		const stream = engine.streamFn(engine.model, normalizeContext({ messages, tools: [] }), {
			signal: req.signal,
		});
		let raw = "";
		for await (const event of stream) {
			if (event.type === "done") {
				raw = contentText(event.message.content).trim();
				break;
			}
			if (event.type === "error") throw new Error(event.error.errorMessage ?? "the model call failed");
		}
		const tokens = parseTokens(raw);
		if (!tokens)
			return Response.json({ error: "Model returned invalid annotation JSON" }, { status: 502 });
		return Response.json({ tokens });
	} catch (error) {
		return Response.json({ error: String(error instanceof Error ? error.message : error) }, { status: 500 });
	}
}