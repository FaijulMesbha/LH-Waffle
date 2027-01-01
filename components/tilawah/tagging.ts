/**
 * TILAWAH color-coding: the rules and exceptions of the tilawah cheatsheet
 * (~/Documents/Documents/Tilawah/tilawah-cheatsheet.html, from TQTD 1001 /
 * 1002 / 2002), applied to the ayah text at render time. Pure function, no
 * data mutation: `tagAyah` walks the text as grapheme clusters (base letter +
 * its harakat/madd/waqf marks), assigns at most ONE category per cluster —
 * exceptions before rules — and returns tokens whose concatenated text is the
 * input string verbatim. The scoring pipeline keeps working on the raw string;
 * only the rendered <p> consumes this.
 */

export type TagCategory =
	// Exceptions (listed first in the legend)
	| "waqf-sign" // stop marks ۖ ۗ ۚ ۞ ۡ — and the rule changes they force
	| "qalqalah-kubrah" // qalqalah letter stopped on → heavy bounce
	| "muqattaat" // isolated letters (حم عسق) — read by name, never linked
	| "lafzjalalah" // لفظ الجلالة الله (+ its lam-meets-lam/ra idgham)
	| "iqlab" // nun sakinah/tanwin → م before ب, with ghunnah
	| "syamsi" // silent ل of the الـ prefix before a solar letter
	| "lin" // soft و/ي (sukun + moved) — never prolonged
	| "nun-silent" // nun/tanwin before ر ل — silent, class-note exception
	// Rules
	| "madd" // madd asliī: ا و ي + its vowel, or the small ٰ madd sign
	| "mad-hamzah" // mad farīʿ by hamzah (4–5; 2 on waqf)
	| "mad-sukun" // mad farīʿ by sukun (6; نبر 4 in some cases)
	| "shaddah" // held, stressed letter (2 harakāt)
	| "qalqalah" // ق ط ب ج د bouncing mid-verse (sughrah)
	| "nun-izhar" // clear nun/tanwin before ء هـ ع ح غ خ (and ا)
	| "nun-idgham" // merge with ghunnah before ي ن م و
	| "nun-ikhfa" // conceal with ghunnah before the 15 letters
	| "mim-ikhfa" // ikhfa shafawi: مْ before ب
	| "mim-idgham" // idgham mīmī: مْ on م
	| "ta-marbuta" // ة — read هـ on waqf
	| "lam-qamari" // clear ل of the الـ prefix
	| "lam-fil" // silent ل inside a verb (alif before it takes fathah)

export type TaggedToken = { text: string; cat?: TagCategory };

/** Distinct fg hex per category; the render adds a soft tint (fg + "26"). */
export const CATEGORY_META: Record<TagCategory, { label: string; fg: string }> = {
	// ── Exceptions
	"waqf-sign": { label: "Waqf sign — stop mark", fg: "#f59e0b" },
	"qalqalah-kubrah": { label: "Qalqalah kubrah — heavy bounce on stop", fg: "#dc2626" },
	muqattaat: { label: "Muqattaʿat — isolated letters, named", fg: "#9333ea" },
	lafzjalalah: { label: "Lāfz al-Jalālah — الله", fg: "#c026d3" },
	iqlab: { label: "Iqlāb — nun becomes م before ب", fg: "#ec4899" },
	syamsi: { label: "Syamsi lam — silent ل in الـ", fg: "#ca8a04" },
	lin: { label: "Lin — soft و/ي, no prolongation", fg: "#92400e" },
	"nun-silent": { label: "Nun/tanwin + ر ل — silent (class note)", fg: "#64748b" },
	// ── Rules
	madd: { label: "Madd asliī — natural, 2 counts", fg: "#2563eb" },
	"mad-hamzah": { label: "Mad farʿī by hamzah — 4–5 counts", fg: "#4f46e5" },
	"mad-sukun": { label: "Mad farʿī by sukun — 6 counts", fg: "#0891b2" },
	shaddah: { label: "Shaddah — held, stressed letter", fg: "#15803d" },
	qalqalah: { label: "Qalqalah sughrā — bounce mid-verse", fg: "#0d9488" },
	"nun-izhar": { label: "Izhār — clear nun/tanwin", fg: "#0369a1" },
	"nun-idgham": { label: "Idghām — merge with ghunnah", fg: "#4d7c0f" },
	"nun-ikhfa": { label: "Ikhfāʿ — conceal with ghunnah", fg: "#b45309" },
	"mim-ikhfa": { label: "Ikhfā shafawi — mim before ب", fg: "#d97706" },
	"mim-idgham": { label: "Idghām mīmī — mim on mim", fg: "#84cc16" },
	"ta-marbuta": { label: "Ta marbūṭah — read هـ on stop", fg: "#be185d" },
	"lam-qamari": { label: "Qamari lam — clear ل in الـ", fg: "#38bdf8" },
	"lam-fil": { label: "Lam fil — silent ل in a verb", fg: "#7c3aed" },
};

/** Legend order: exceptions first, then rules. */
export const EXCEPTION_CATS: readonly TagCategory[] = [
	"waqf-sign",
	"qalqalah-kubrah",
	"muqattaat",
	"lafzjalalah",
	"iqlab",
	"syamsi",
	"lin",
	"nun-silent",
];
export const RULE_CATS: readonly TagCategory[] = [
	"madd",
	"mad-hamzah",
	"mad-sukun",
	"shaddah",
	"qalqalah",
	"nun-izhar",
	"nun-idgham",
	"nun-ikhfa",
	"mim-ikhfa",
	"mim-idgham",
	"ta-marbuta",
	"lam-qamari",
	"lam-fil",
];

/* ------------------------------------------------------------------ marks */

const FATHA = "\u064E";
const DAMMA = "\u064F";
const KASRA = "\u0650";
const SHADDA = "\u0651";
const SUKUN = "\u0652";
const TANWIN = ["\u064B", "\u064C", "\u064D"]; // fatha/kasra/dhommah tanween
const DAGGER = "\u0670"; // small madd sign ٰ
const TATWEEL = "\u0640";
/** Everything that attaches to a base letter (incl. the waqf signs). */
const MARK_RE = /[\u0610-\u061B\u064B-\u065F\u0670\u06D6-\u06ED\u06E0-\u06E1\u0640]/;

const STOP_SIGNS = new Set(["ۖ", "ۗ", "ۚ", "۞", "ۡ"]); // U+06D6 06D7 06DA 06DE 06E1
const HAMZAH = new Set(["ء", "أ", "إ", "آ", "ؤ", "ئ"]);
const QALQALAH = new Set(["ق", "ط", "ب", "ج", "د"]);
const SOLAR = new Set(["ط", "ث", "د", "ذ", "ر", "ز", "س", "ش", "ص", "ض", "ظ"]);
const MUQATTAAT_WORDS = new Set(["حم", "عسق"]);
const LAFZ_JALALAH = "الله";
/** Single-letter connectives that can precede the الـ prefix. */
const PREFIX_CONNECTIVES = new Set(["و", "ف", "ب", "ل", "ك"]);

/** Outcome sets for nun sakinah / tanwin (cheatsheet card 5 — the alif rides
 * with the hamzah letters; ر ل is the class-note silent pair). */
const OUTCOME: Array<[Set<string>, TagCategory]> = [
	[new Set(["ء", "أ", "إ", "آ", "ؤ", "ئ", "ة", "ه", "ع", "ح", "غ", "خ", "ا"]), "nun-izhar"],
	[new Set(["ي", "ن", "م", "و"]), "nun-idgham"],
	[new Set(["ب"]), "iqlab"],
	[new Set(["ت", "ث", "ج", "د", "ذ", "ز", "س", "ش", "ص", "ض", "ط", "ظ", "ق", "ف", "ك"]), "nun-ikhfa"],
	[new Set(["ر", "ل"]), "nun-silent"],
];

function outcomeFor(base: string): TagCategory | undefined {
	for (const [set, cat] of OUTCOME) if (set.has(base)) return cat;
	return undefined;
}

/* ------------------------------------------------------------- clustering */

type Cluster = { base: string; marks: string; text: string; start: number };
type Word = { start: number; end: number }; // half-open cluster-index range

/** Split the text into clusters (base + attached marks) and words (runs of
 * clusters between whitespace runs). Whitespace stays OUT of the cluster
 * list and is re-emitted verbatim at the end, so tokens concatenate back to
 * the exact input. */
function parse(text: string): { clusters: Cluster[]; words: Word[]; spaces: Array<[number, number]> } {
	const clusters: Cluster[] = [];
	const words: Word[] = [];
	const spaces: Array<[number, number]> = [];
	let runStart = -1;
	const close = () => {
		if (runStart >= 0) {
			words.push({ start: runStart, end: clusters.length });
			runStart = -1;
		}
	};
	let i = 0;
	while (i < text.length) {
		const ch = text[i]!;
		if (/\s/.test(ch)) {
			close();
			let j = i;
			while (j < text.length && /\s/.test(text[j]!)) j++;
			spaces.push([i, j]);
			i = j;
			continue;
		}
		if (runStart < 0) runStart = clusters.length;
		if (MARK_RE.test(ch)) {
			// orphan mark (not in this data) — kept as its own cluster
			clusters.push({ base: ch, marks: "", text: ch, start: i });
			i++;
			continue;
		}
		let marks = "";
		let j = i + 1;
		while (j < text.length && MARK_RE.test(text[j]!)) {
			marks += text[j];
			j++;
		}
		clusters.push({ base: ch, marks, text: text.slice(i, j), start: i });
		i = j;
	}
	close();
	return { clusters, words, spaces };
}

/* ----------------------------------------------------------------- tagging */

export function tagAyah(text: string): TaggedToken[] {
	const { clusters, words, spaces } = parse(text);
	const cats: Array<TagCategory | undefined> = clusters.map(() => undefined);

	/** First cluster index of the word after word `wi`, or null at ayah end. */
	const nextWordStart = (wi: number): number | null => {
		const w = words[wi + 1];
		return w && w.end > w.start ? w.start : null;
	};

	for (let wi = 0; wi < words.length; wi++) {
		const w = words[wi]!;
		const norm = clusters
			.slice(w.start, w.end)
			.map((c) => c.base)
			.join("")
			.split(TATWEEL)
			.join("");

		// Whole-word exceptions: muqattaʿat, lāfz al-jalālah.
		if (MUQATTAAT_WORDS.has(norm)) {
			for (let k = w.start; k < w.end; k++) cats[k] = "muqattaat";
			continue;
		}
		if (norm === LAFZ_JALALAH) {
			for (let k = w.start; k < w.end; k++) cats[k] = "lafzjalalah";
			// idgham exception: a ل/ر opening the NEXT word meets this ل.
			const ni = nextWordStart(wi);
			if (ni !== null && (clusters[ni]!.base === "ل" || clusters[ni]!.base === "ر")) {
				cats[ni] = "lafzjalalah";
			}
		}

		// al- prefix (optionally after one connective letter): syamsi vs qamari.
		let rest = norm;
		let offset = 0;
		if (PREFIX_CONNECTIVES.has(rest[0] ?? "")) {
			rest = rest.slice(1);
			offset = 1;
		}
		const alPrefix = rest.startsWith("ال") && rest.length > 2 && norm !== LAFZ_JALALAH;
		if (alPrefix) {
			const lamIdx = w.start + offset + 1;
			const nextIdx = w.start + offset + 2;
			cats[lamIdx] = SOLAR.has(clusters[nextIdx]!.base) ? "syamsi" : "lam-qamari";
		}

		// Letter pass — first match wins, exceptions before rules.
		for (let k = w.start; k < w.end; k++) {
			if (cats[k] !== undefined) continue; // prefix/whole-word tag stands
			const c = clusters[k]!;
			const b = c.base;
			const m = c.marks;
			const wordFinal = k === w.end - 1;
			// The next cluster in reading order (same word, else next word).
			const nextIdx = wordFinal ? nextWordStart(wi) : k + 1;
			const nextCluster = nextIdx !== null ? clusters[nextIdx]! : null;

			// a) stop signs
			if (STOP_SIGNS.has(b)) {
				cats[k] = "waqf-sign";
				continue;
			}
			// b) nun sakinah
			if (b === "ن" && m.includes(SUKUN) && nextCluster) {
				const cat = outcomeFor(nextCluster.base);
				if (cat) {
					cats[k] = cat;
					continue;
				}
			}
			// c) word-final tanwin — same outcome lookup
			if (wordFinal && TANWIN.some((t) => m.includes(t)) && nextCluster) {
				const cat = outcomeFor(nextCluster.base);
				if (cat) {
					cats[k] = cat;
					continue;
				}
			}
			// d) ta marbūṭah
			if (b === "ة") {
				cats[k] = "ta-marbuta";
				continue;
			}
			// e) mim sakinah
			if (b === "م" && m.includes(SUKUN) && nextCluster) {
				if (nextCluster.base === "ب") {
					cats[k] = "mim-ikhfa";
					continue;
				}
				if (nextCluster.base === "م") {
					cats[k] = "mim-idgham";
					continue;
				}
			}
			// f) lin — soft و/ي: sukun then a moved letter (same word)
			if ((b === "و" || b === "ي") && m.includes(SUKUN) && !wordFinal) {
				const nx = clusters[k + 1]!;
				if ([FATHA, DAMMA, KASRA, ...TANWIN].some((t) => nx.marks.includes(t))) {
					cats[k] = "lin";
					continue;
				}
			}
			// g) madd family — marked carriers (vowel + madd letter, the small
			// ٰ sign, alif-hamzah) plus BARE natural-madd alif: mad asliī needs
			// no trigger, and this script writes long alifs unmarked. The الـ
			// prefix alif is excluded.
			const isPrefixAlif = alPrefix && k === w.start + offset;
			// An alif right after a connective (وَ/فَ/بِ/لِ/كِ) is hamzat-wasel
			// territory, not a natural-madd alif (e.g. وَاسْأَلْ، فَاصْفَحْ).
			const afterConnective = offset === 1 && k === w.start + 1;
			const isMaddCarrier =
				m.includes(DAGGER) ||
				(b === "ا" && m.includes(FATHA)) ||
				(b === "و" && m.includes(DAMMA)) ||
				((b === "ي" || b === "ى") && m.includes(KASRA)) ||
				b === "آ" ||
				(!m && b === "ا" && k > w.start && !isPrefixAlif && !afterConnective);
			if (isMaddCarrier) {
				if (b === "آ") {
					cats[k] = "madd"; // alif-hamzah: treated as madd, no branch
				} else if (nextCluster && HAMZAH.has(nextCluster.base)) {
					cats[k] = "mad-hamzah";
				} else if (nextCluster && nextCluster.marks.includes(SUKUN)) {
					cats[k] = "mad-sukun";
				} else {
					cats[k] = "madd";
				}
				continue;
			}
			// h) shaddah
			if (m.includes(SHADDA)) {
				cats[k] = "shaddah";
				continue;
			}
			// i) qalqalah — kubrah when stopped on (word-final + stop sign or ayah end)
			if (QALQALAH.has(b)) {
				const stopped =
					wordFinal && (nextIdx === null || STOP_SIGNS.has(clusters[nextIdx]!.base));
				cats[k] = stopped ? "qalqalah-kubrah" : "qalqalah";
				continue;
			}
			// j) lam fil — ا(fatha) ل(sukun) inside a verb
			if (b === "ل" && m.includes(SUKUN) && k > w.start) {
				const pv = clusters[k - 1]!;
				if (pv.base === "ا" && pv.marks.includes(FATHA)) cats[k] = "lam-fil";
			}
		}
	}

	// Emit tokens in original order: whitespace runs verbatim, clusters tagged.
	const tokens: TaggedToken[] = [];
	let cursor = 0;
	const pushGap = (upto: number) => {
		while (cursor < upto) {
			const sp = spaces.find(([a]) => a === cursor);
			const end = sp ? sp[1] : cursor + 1;
			tokens.push({ text: text.slice(cursor, end) });
			cursor = end;
		}
	};
	for (let k = 0; k < clusters.length; k++) {
		const c = clusters[k]!;
		pushGap(c.start);
		tokens.push({ text: c.text, cat: cats[k] });
		cursor = c.start + c.text.length;
	}
	pushGap(text.length);
	return tokens;
}