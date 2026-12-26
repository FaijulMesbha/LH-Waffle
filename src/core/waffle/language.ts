/**
 * THE SESSION'S TEACHING LANGUAGE (segment 24, language addendum L7).
 *
 * A language on a chat is a TEACHING preference, not a translation request
 * and not interface localisation: the learner reads and answers in the
 * target language, while explanations, corrections and meta-commentary
 * stay in English. The directive is composed at runtime (teacher-agent's
 * system prompt) — never baked into `src/agent/prompts/**`, which stays
 * language-neutral.
 *
 * Pure: no IO, no clock, no imports outside `src/core`.
 */
import type { ChatLanguage } from "../contracts/chat.ts";

const ARABIC_DIRECTIVE =
	"LANGUAGE OF TEACHING — ARABIC. This session's subject language is Arabic. " +
	"Use Arabic for examples, drills, quiz items, and vocabulary; keep explanations, corrections, and meta-commentary in English. " +
	"Vocalise every new Arabic word with full harakat (short vowels, tanween, shadda, sukun) and transliterate it, glossing it in English the first time it appears. " +
	"Pose the question in the target language, but accept an answer in either script or transliteration; " +
	"correct in English, then restate the correct Arabic form with its harakat.";

const MALAY_DIRECTIVE =
	"LANGUAGE OF TEACHING — BAHASA MELAYU. This session's subject language is Bahasa Melayu. " +
	"Use Bahasa Melayu for examples, drills, quiz items, and vocabulary; keep explanations, corrections, and meta-commentary in English. " +
	"Write Malay in ordinary Latin script — never force Arabic or Jawi script — and gloss new Malay words in English the first time they appear. " +
	"Pose the question in the target language, but accept an answer in either script or transliteration; " +
	"correct in English, then restate the correct Bahasa Melayu form.";

/**
 * The system-prompt directive for a session language.
 *
 * `null` and `"en"` compose NOTHING: English is the app's default voice and
 * the base prompts already assume it — a directive there would only add
 * noise and change the byte-identical base prompt. Arabic and Bahasa
 * Melayu each get one compact paragraph that wins over generic voice rules
 * because the agent appends it AFTER the composed segments.
 */
export function languageDirective(language: ChatLanguage | null): string | null {
	if (language === "ar") return ARABIC_DIRECTIVE;
	if (language === "ms") return MALAY_DIRECTIVE;
	return null;
}
