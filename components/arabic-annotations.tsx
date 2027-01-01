"use client";

/**
 * ARABIC READING AID (owner, 2026-12-21; ported into the repo 2027-01-01 so
 * rebuilds keep it): the model wraps every Arabic word as
 * `[[ar:ARABIC|TRANSLIT|GLOSS]]` (shared/40-formatting.md); this file parses
 * those tags — and plain Arabic runs — into inline runs carrying a small `ع`
 * button. Clicking the button opens a fixed popover with the transliteration
 * and the English meaning; hovering either side highlights the matching word
 * on the other side by index. Untagged runs resolve lazily through
 * POST /api/waffle/arabic/annotate — ONE sentence per request, never the
 * conversation — and the result is cached per run text, so a gloss query
 * never re-fills the session's prompt cache.
 */
import {
	cloneElement,
	useEffect,
	useRef,
	useState,
	isValidElement,
	Fragment,
	type ReactNode,
} from "react";
import { usePopoverDismiss } from "@/components/popover-dismiss";

export type ArabicToken = { arabic: string; translit: string; gloss: string };
export type ArabicPart =
	| { kind: "token"; token: ArabicToken; index: number }
	| { kind: "gap"; text: string };
export type ArabicSegment =
	| { kind: "text"; text: string }
	| { kind: "run"; parts: ArabicPart[] };

const TAG_RE = /\[\[ar:([^|\]]+)\|([^|\]]+)\|([^\]]+)\]\]/g;
const AR_WORD_RE =
	/[\u0621-\u064A\u066E-\u06D3\u06FA-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF][\u0621-\u064A\u064B-\u065F\u0670\u0640\u06D6-\u06ED\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]*/g;
/** Any `[[ar:` span, well-formed or not — plain Arabic inside it stays raw. */
const TAG_SPAN_RE = /\[\[ar:[^\]]*\]/g;
const LATIN_OR_DIGIT = /[A-Za-z0-9]/;

/** A gap may join two runs when it carries no Latin letter or digit; plain
 *  runs also cap the gap length (owner, 2026-12-21: 40 chars). */
function joins(gap: string, cap: number): boolean {
	return !LATIN_OR_DIGIT.test(gap) && gap.length <= cap;
}

export function parseArabicText(text: string): ArabicSegment[] {
	const ranges: { start: number; end: number; token: ArabicToken }[] = [];
	for (const m of text.matchAll(TAG_RE)) {
		ranges.push({
			start: m.index!,
			end: m.index! + m[0].length,
			token: { arabic: m[1]!.trim(), translit: m[2]!.trim(), gloss: m[3]!.trim() },
		});
	}
	const spans: { start: number; end: number }[] = [];
	for (const m of text.matchAll(TAG_SPAN_RE)) spans.push({ start: m.index!, end: m.index! + m[0].length });
	for (const m of text.matchAll(AR_WORD_RE)) {
		const start = m.index!;
		const end = start + m[0].length;
		const inside = [...ranges, ...spans].some((r) => start < r.end && end > r.start);
		if (inside) continue;
		ranges.push({ start, end, token: { arabic: m[0], translit: "", gloss: "" } });
	}
	ranges.sort((a, b) => a.start - b.start);

	const segments: ArabicSegment[] = [];
	let cursor = 0;
	let runParts: ArabicPart[] | null = null;
	const flush = () => {
		if (runParts) {
			segments.push({ kind: "run", parts: runParts });
			runParts = null;
		}
	};
	for (const r of ranges) {
		const gap = text.slice(cursor, r.start);
		if (runParts && joins(gap, r.token.translit ? Number.POSITIVE_INFINITY : 40)) {
			runParts.push({ kind: "gap", text: gap });
		} else {
			flush();
			if (gap) segments.push({ kind: "text", text: gap });
			runParts = [];
		}
		runParts.push({ kind: "token", token: r.token, index: runParts.filter((p) => p.kind === "token").length });
		cursor = r.end;
	}
	flush();
	if (cursor < text.length) segments.push({ kind: "text", text: text.slice(cursor) });
	return segments;
}

/** Module-level gloss cache: one run text → one annotation round trip. */
const annotationCache = new Map<string, ArabicToken[]>();

function ArabicRun({ tokens, parts }: { tokens: ArabicToken[]; parts: ArabicPart[] }) {
	const [hoverIdx, setHoverIdx] = useState<number | null>(null);
	const [open, setOpen] = useState(false);
	const [resolved, setResolved] = useState<ArabicToken[]>(tokens);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [anchor, setAnchor] = useState<{ left: number; top: number } | null>(null);
	const rootRef = useRef<HTMLSpanElement | null>(null);
	const btnRef = useRef<HTMLSpanElement | null>(null);
	const mounted = useRef(true);
	useEffect(() => () => {
		mounted.current = false;
	}, []);
	usePopoverDismiss(rootRef, open, () => setOpen(false));
	useEffect(() => {
		if (!open) return;
		const close = () => setOpen(false);
		window.addEventListener("scroll", close, true);
		window.addEventListener("resize", close);
		return () => {
			window.removeEventListener("scroll", close, true);
			window.removeEventListener("resize", close);
		};
	}, [open]);

	const toggle = (e: { preventDefault(): void; stopPropagation(): void }) => {
		e.preventDefault();
		e.stopPropagation();
		if (open) {
			setOpen(false);
			return;
		}
		const rect = btnRef.current?.getBoundingClientRect();
		if (rect)
			setAnchor({
				left: Math.max(8, Math.min(rect.left, window.innerWidth - 340)),
				top: rect.bottom + 6,
			});
		setOpen(true);
		if (resolved.every((t) => !t.translit)) {
			const runText = parts.map((p) => (p.kind === "token" ? p.token.arabic : p.text)).join("");
			const hit = annotationCache.get(runText);
			if (hit) {
				setResolved(hit);
				return;
			}
			setLoading(true);
			setError(null);
			void (async () => {
				try {
					const res = await fetch("/api/waffle/arabic/annotate", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ text: runText }),
					});
					if (!res.ok) throw new Error("annotate failed");
					const json = (await res.json()) as { tokens?: ArabicToken[] };
					const list = json.tokens;
					if (!Array.isArray(list) || list.length === 0 || list.some((t) => typeof t?.arabic !== "string"))
						throw new Error("bad payload");
					annotationCache.set(runText, list);
					setResolved(list);
				} catch {
					setError("Could not load transliteration");
				} finally {
					if (mounted.current) setLoading(false);
				}
			})();
		}
	};

	const gold = (i: number) => ({
		background: hoverIdx === i ? "var(--lh-gold-soft)" : undefined,
		borderRadius: 3,
	});
	const hoverProps = (i: number) => ({
		onMouseEnter: () => setHoverIdx(i),
		onMouseLeave: () => setHoverIdx(null),
	});

	return (
		<span ref={rootRef} data-testid="arabic-run" dir="rtl">
			{parts.map((p, k) =>
				p.kind === "gap" ? (
					<span key={k}>{p.text}</span>
				) : (
					<span
						key={k}
						data-testid="arabic-word"
						style={gold(p.index)}
						{...hoverProps(p.index)}
					>
						{p.token.arabic}
					</span>
				),
			)}
			{/* span role="button", NOT a nested <button>: runs sit inside the
			    option rows' own buttons (owner, 2026-12-21). */}
			<span
				ref={btnRef}
				role="button"
				tabIndex={0}
				aria-label="Show transliteration and English meaning"
				title="Transliteration and meaning"
				onClick={toggle}
				onKeyDown={(e) => {
					if (e.key === "Enter" || e.key === " ") toggle(e);
				}}
				className="ml-1 inline-flex size-4 cursor-pointer items-center justify-center rounded border border-border align-baseline text-[10px] text-muted-foreground hover:text-foreground"
			>
				ع
			</span>
			{open && anchor && (
				<span
					dir="ltr"
					className="fixed z-50 max-w-sm rounded border border-border bg-card p-2 text-xs shadow-xl"
					style={{ left: anchor.left, top: anchor.top }}
				>
					{loading ? (
						<span data-testid="arabic-loading" className="text-muted-foreground">
							Loading transliteration…
						</span>
					) : error ? (
						<span data-testid="arabic-error" className="text-muted-foreground">
							{error}
						</span>
					) : (
						<>
							<span className="block text-muted-foreground">Transliteration</span>
							<span data-testid="arabic-translit" className="block italic">
								{resolved.map((t, i) => (
									<span key={i} style={gold(i)} {...hoverProps(i)}>
										{i ? " " : ""}
										{t.translit}
									</span>
								))}
							</span>
							<span className="block text-muted-foreground">Meaning</span>
							<span data-testid="arabic-gloss" className="block">
								{resolved.map((t, i) => (
									<span key={i} style={gold(i)} {...hoverProps(i)}>
										{i ? " " : ""}
										{t.gloss}
									</span>
								))}
							</span>
						</>
					)}
				</span>
			)}
		</span>
	);
}

const SKIP_TYPES = new Set(["code", "pre", "kbd", "script", "style"]);

function walk(node: ReactNode): ReactNode {
	if (typeof node === "string") {
		return parseArabicText(node).map((s, i) =>
			s.kind === "text" ? (
				s.text
			) : (
				<ArabicRun
					key={i}
					parts={s.parts}
					tokens={s.parts.flatMap((p) => (p.kind === "token" ? [p.token] : []))}
				/>
			),
		);
	}
	if (Array.isArray(node)) return node.map((n, i) => <Fragment key={i}>{walk(n)}</Fragment>);
	if (node === null || node === undefined || typeof node === "number" || typeof node === "boolean") return node;
	if (isValidElement(node)) {
		const type = node.type as unknown;
		if (typeof type === "string" && SKIP_TYPES.has(type)) return node;
		if (type === ArabicRun) return node;
		const children = (node.props as { children?: ReactNode }).children;
		if (children === undefined) return node;
		return cloneElement(node, undefined, walk(children));
	}
	return node;
}

/** Recursively annotate markdown children (md-blocks overrides call this). */
export function annotateChildren(children: ReactNode): ReactNode {
	return walk(children);
}

/** Plain-text entry point (MessageResponse's non-Streamdown branch). */
export function AnnotatedText({ text }: { text: string }) {
	return <>{annotateChildren(text)}</>;
}

