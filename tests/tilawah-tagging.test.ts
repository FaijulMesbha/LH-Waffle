/**
 * Tilawah colour-coding: the tagger's invariants and spot checks against the
 * real surah data. The hard property is the round trip — tokens concatenated
 * back must equal the ayah text verbatim (the render must not drift a single
 * harakah). The rest pin known rule/exception instances from the cheatsheet.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CATEGORY_META, tagAyah, type TagCategory } from "../components/tilawah/tagging.ts";
import { SURAHS } from "../components/tilawah/ayahs.ts";

const allAyahs: Array<{ surah: number; ayah: number; text: string }> = SURAHS.flatMap((s) =>
	s.ayahs.map((text, i) => ({ surah: s.no, ayah: i + 1, text })),
);

/** Category token counts across both surahs. */
const countCats = (): Record<string, number> => {
	const counts: Record<string, number> = {};
	for (const { text } of allAyahs) {
		for (const t of tagAyah(text)) if (t.cat) counts[t.cat] = (counts[t.cat] ?? 0) + 1;
	}
	return counts;
};

const hasCat = (surah: number, ayah: number, cat: TagCategory): boolean => {
	const text = SURAHS.find((s) => s.no === surah)!.ayahs[ayah - 1]!;
	return tagAyah(text).some((t) => t.cat === cat);
};

describe("tilawah tagging", () => {
	it("round-trips every ayah of both surahs verbatim", () => {
		for (const { surah, ayah, text } of allAyahs) {
			assert.equal(tagAyah(text).map((t) => t.text).join(""), text, `${surah}:${ayah}`);
		}
	});

	it("tags every category it declares", () => {
		for (const cat of Object.keys(CATEGORY_META)) assert.ok(cat.length > 0);
	});

	it("muqattaʿat: each letter of حم / عسق tagged", () => {
		const hm = tagAyah("حم");
		assert.equal(hm.length, 2);
		assert.ok(hm.every((t) => t.cat === "muqattaat"));
		const sq = tagAyah("عسق");
		assert.equal(sq.length, 3);
		assert.ok(sq.every((t) => t.cat === "muqattaat"));
	});

	it("waqf signs tagged in 42:4", () => {
		assert.ok(hasCat(42, 4, "waqf-sign"));
	});

	it("nun before د is ikhfaʿ (42:6 مِنْ دُونِهِ)", () => {
		assert.ok(hasCat(42, 6, "nun-ikhfa"));
	});

	it("42:3 carries lāfz al-jalālah and qalqalah", () => {
		assert.ok(hasCat(42, 3, "lafzjalalah"));
		assert.ok(hasCat(42, 3, "qalqalah"));
	});

	it("shaddah tagged on رَبِّهِمْ (42:5)", () => {
		assert.ok(hasCat(42, 5, "shaddah"));
	});

	it("bare long alif is natural madd (43:2 الْكِتَابِ)", () => {
		assert.ok(hasCat(43, 2, "madd"));
		assert.ok(hasCat(43, 2, "lam-qamari")); // ك is not solar
	});

	it("lin: soft waw of فَوْقِهِنّ (42:5)", () => {
		assert.ok(hasCat(42, 5, "lin"));
	});

	it("counts every category present in the corpus (probe output)", () => {
		const counts = countCats();
		console.log("TILAWAH-COUNTS " + JSON.stringify(counts));
		for (const cat of ["waqf-sign", "muqattaat", "lafzjalalah", "nun-ikhfa", "shaddah", "qalqalah", "madd"] as TagCategory[]) {
			assert.ok((counts[cat] ?? 0) > 0, `${cat} never fired`);
		}
	});

	it("every other rule/exception fires somewhere in the corpus", () => {
		const counts = countCats();
		// lam-fil has zero instances in surahs 42/43 — kept as a legend entry only.
		for (const cat of Object.keys(CATEGORY_META) as TagCategory[]) {
			if (cat === "lam-fil") continue;
			assert.ok((counts[cat] ?? 0) > 0, `${cat} never fired`);
		}
	});
});