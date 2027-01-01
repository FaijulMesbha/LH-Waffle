"use client";

/**
 * TILAWAH: recitation practice for surah 42 (Ash-Shura) and 43 (Az-Zukhruf).
 * Per ayah: play the reference recitation (everyayah.com, Alafasy), record the
 * user's voice through the pcm-capture worklet into Deepgram (nova-3, Arabic —
 * &language=ar added over the dictation config), then score word-match against
 * the ayah text. Wiring mirrors components/dictation.tsx: one app-lifetime
 * AudioContext at 16kHz, per-run source/worklet nodes, subprotocol = credential
 * type ("bearer" / "token"), finals from msg.type === "Results". State is a
 * simple per-ayah machine (idle | recording | scored) — no persistence.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { METER_CELLS, rmsToMeter } from "@/components/dictation";
import { SURAHS, type SurahNo } from "@/components/tilawah/ayahs";
import { CATEGORY_META, EXCEPTION_CATS, RULE_CATS, type TagCategory, tagAyah } from "@/components/tilawah/tagging";

/** Deepgram streaming params — the dictation config plus &language=ar. */
const DG_URL =
	"wss://api.deepgram.com/v1/listen" +
	"?model=nova-3" +
	"&language=ar" +
	"&encoding=linear16" +
	"&sample_rate=16000" +
	"&channels=1" +
	"&smart_format=true" +
	"&punctuate=true" +
	"&interim_results=true" +
	"&endpointing=300";

/** Reference recitations (Alafasy, 128kbps) — everyayah.com names files by
 * zero-padded surah and ayah: 42:1 → 042001.mp3. */
const RECITATION_BASE = "https://everyayah.com/data/Alafasy_128kbps/";

function pad3(n: number): string {
	return String(n).padStart(3, "0");
}

/* ------------------------------------------------------------------ scoring */

/** Diacritics / marks stripped for matching (U+0610–U+061B, U+064B–U+065F,
 * U+0670, U+06D6–U+06ED) plus the tatweel U+0640. */
const STRIP = new RegExp("[\\u0610-\\u061B\\u064B-\\u065F\\u0670\\u06D6-\\u06ED\\u0640]", "g");

/** Orthographic normalizations: أ إ آ ٱ → ا, ة → ه. */
const ALIF_MAP: Record<string, string> = { "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا" };

function normalizeChar(ch: string): string {
	const folded = ALIF_MAP[ch];
	if (folded !== undefined) return folded;
	if (ch === "ة") return "ه";
	if (ch === "ى") return "ي"; // alef maqsura vs final ya (Deepgram writes ي)
	if (ch === "ی") return "ي";
	if (ch === "ک") return "ك";
	return ch;
}

/** Normalize an Arabic text into comparable words: strip marks, fold alif/ta
 * marbuta/ya variants, drop punctuation (، ؟ . from smart_format), collapse
 * whitespace, split. */
export function normalize(text: string): string[] {
	const folded = Array.from(text)
		.map(normalizeChar)
		.join("")
		.replace(STRIP, "")
		.replace(/[^\u0621-\u064A\s]/g, "")
		.toLowerCase();
	return folded.split(/\s+/).filter((w) => w.length > 0);
}

/** Muqatta'at: the ayah text is joined letters (عسق) but recitation speaks the
 * letter names ("عين سين قاف") — Deepgram transcribes what it hears. */
const MUQATTAAT: Record<string, string[]> = {
	حم: ["حا ميم", "حاء ميم"],
	عسق: ["عين سين قاف"],
};

function levenshtein(a: string, b: string): number {
	let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		const cur = [i];
		for (let j = 1; j <= b.length; j++) {
			cur[j] = Math.min(
				prev[j]! + 1,
				cur[j - 1]! + 1,
				prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
			);
		}
		prev = cur;
	}
	return prev[b.length]!;
}

function similarity(a: string, b: string): number {
	const m = Math.max(a.length, b.length);
	return m === 0 ? 1 : 1 - levenshtein(a, b) / m;
}

/** Best fuzzy similarity of one expected word against any heard word. */
function bestSim(word: string, heard: string[]): number {
	let best = 0;
	for (const h of heard) best = Math.max(best, similarity(word, h));
	return best;
}

/** Score against the transcript, order-insensitive and tolerant: exact learned
 * words score 1; fuzzier hears (Deepgram spelling drift, dropped endings) score
 * partial credit at >= 0.6; muqatta'at score per spoken letter-name. */
export function score(target: string, transcript: string): { accuracy: number; matched: boolean[] } {
	const targetWords = normalize(target);
	const heardWords = normalize(transcript);
	const only = targetWords[0];
	if (targetWords.length === 1 && only && MUQATTAAT[only]) {
		if (heardWords.includes(only) || heardWords.join("").includes(only)) {
			return { accuracy: 1, matched: [true] };
		}
		let best = 0;
		const heard = new Set(heardWords);
		for (const form of MUQATTAAT[only]) {
			const names = normalize(form);
			// Letter names are too close to each other for fuzzy credit
			// (عين/سين differ by one letter) — count exact names only.
			const hits = names.filter((n) => heard.has(n)).length;
			best = Math.max(best, hits / names.length);
		}
		// Fallback partial credit: how many of the joined letters (ع س ق) show
		// up anywhere in what Deepgram heard ("عين", "كس" → 1/3).
		const joined = heardWords.join("");
		const covered = Array.from(only).filter((ch) => joined.includes(ch)).length;
		best = Math.max(best, covered / Array.from(only).length);
		return { accuracy: best, matched: [best >= 0.6] };
	}
	const credits = targetWords.map((w) => {
		const seen = new Set(heardWords);
		if (seen.has(w)) return 1;
		const s = bestSim(w, heardWords);
		return s >= 0.6 ? s : 0;
	});
	const matched = credits.map((c) => c >= 0.6);
	const hits = credits.reduce((a, b) => a + b, 0);
	return { accuracy: targetWords.length === 0 ? 1 : hits / targetWords.length, matched };
}

/* ------------------------------------------------------------- capture graph */

/** App-lifetime AudioContext + module-load memo (dictation.tsx mitigation C):
 * created under the click gesture and NEVER closed — per-run nodes die at
 * teardown instead. */
let sharedCtx: AudioContext | null = null;
let workletModule: Promise<void> | null = null;

function ensureAudioGraph(): { ctx: AudioContext; module: Promise<void> } {
	if (!sharedCtx) sharedCtx = new AudioContext({ sampleRate: 16000 });
	if (!workletModule) {
		workletModule = sharedCtx.audioWorklet.addModule("/worklets/pcm-capture.js").catch((e: unknown) => {
			workletModule = null; // failed load: retry next run
			throw e;
		});
	}
	return { ctx: sharedCtx, module: workletModule };
}

/* ------------------------------------------------------------------- surface */

type AyahState = { phase: "idle" | "recording"; transcript: string | null };

export function TilawahSurface() {
	const [surahNo, setSurahNo] = useState<SurahNo>(42);
	const surah = SURAHS.find((s) => s.no === surahNo)!;
	// Cheatsheet legend: right-edge panel, toggleable open/closed.
	const [legendOpen, setLegendOpen] = useState(true);
	// Colour-coding itself can be switched off (header button).
	const [colorsOn, setColorsOn] = useState(true);

	// Per-ayah state machine: idle | recording | scored (transcript != null).
	const [states, setStates] = useState<Record<string, AyahState>>({});
	const [error, setError] = useState<string | null>(null);

	// Whole-surah playback: one Audio at a time, chaining ayah to ayah.
	const [surahPlaying, setSurahPlaying] = useState(false);
	// Live mic meter + pause controls. The meter rides the worklet's own
	// "level" messages (dictation's rmsToMeter), throttled to ~16 fps.
	const [level, setLevel] = useState(0);
	const [recPaused, setRecPaused] = useState(false);
	// What's loaded in the play Audio element (surah + ayah), so the active
	// row's button can flip Play → Pause while that ayah sounds.
	const [playing, setPlaying] = useState<{ no: SurahNo; ayah: number } | null>(null);
	const [playPaused, setPlayPaused] = useState(false);
	const peakRef = useRef(0);
	const meterTickRef = useRef(0);
	const playAudioRef = useRef<HTMLAudioElement | null>(null);
	const closeInfoRef = useRef("");
	const [socketOpen, setSocketOpen] = useState(false);

	const key = (no: SurahNo, ayah: number) => `${no}:${ayah}`;
	const stateOf = (no: SurahNo, ayah: number): AyahState => states[key(no, ayah)] ?? { phase: "idle", transcript: null };

	// Live machinery (non-render values). The MediaStream tracks stop and the
	// per-run nodes disconnect at teardown; the socket is recreated per run.
	const wsRef = useRef<WebSocket | null>(null);
	const streamRef = useRef<MediaStream | null>(null);
	const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
	const workletRef = useRef<AudioWorkletNode | null>(null);
	const gainRef = useRef<GainNode | null>(null);
	/** Frames captured before the socket is OPEN (dictation mitigation A):
	 * flushed in order on open; capped at 256 frames (≈32s). */
	const pendingRef = useRef<ArrayBuffer[]>([]);
	const genRef = useRef(0); // stale-handler guard (dictate pattern)
	const safetyRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	/** The recording's target — finals land here during the run and reach the
	 * state once, at teardown. */
	const bufferRef = useRef<string[]>([]);
	const interimRef = useRef(""); // last non-final transcript, fallback if no final lands
	const targetRef = useRef<{ no: SurahNo; ayah: number } | null>(null);
	const resolveRef = useRef<((text: string) => void) | null>(null);
	/** "Recite along" run: switched the Bluetooth card to handsfree for the
	 * take; teardown restores A2DP. */
	const alongRef = useRef(false);

	/** Full teardown of one run's machinery. Idempotent; generation-guarded by callers. */
	const cleanup = useCallback(() => {
		genRef.current++;
		if (safetyRef.current) {
			clearTimeout(safetyRef.current);
			safetyRef.current = null;
		}
		pendingRef.current = [];
		for (const track of streamRef.current?.getTracks() ?? []) track.stop();
		streamRef.current = null;
		sourceRef.current?.disconnect();
		sourceRef.current = null;
		gainRef.current?.disconnect();
		gainRef.current = null;
		workletRef.current?.disconnect();
		workletRef.current = null;
		// The AudioContext is app-lifetime (mitigation C) — nodes die, it stays.
		const ws = wsRef.current;
		wsRef.current = null;
		if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
			try {
				ws.close();
			} catch {}
		}
		// The deferred transcript lands once, at teardown — the run ends scored.
		const target = targetRef.current;
		if (target) {
			let text = bufferRef.current.join(" ");
			if (!text.trim() && interimRef.current) text = interimRef.current;
			bufferRef.current = [];
			interimRef.current = "";
			targetRef.current = null;
			if (alongRef.current) {
				alongRef.current = false;
				void fetch("/api/audio/profile", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ mode: "a2dp" }),
				}).catch(() => {});
			}
			if (!text.trim()) {
				setError(
					peakRef.current < 0.02
						? `Mic looks silent (peak ${Math.round(peakRef.current * 100)}%) — check the input device, then recite closer.`
						: `Deepgram returned no words for this take (socket ${closeInfoRef.current || "never closed"}) — recite closer and slower.`,
				);
			}
			setStates((prev) => ({ ...prev, [key(target.no, target.ayah)]: { phase: "idle", transcript: text } }));
			resolveRef.current?.(text);
		} else {
			resolveRef.current?.(""); // aborted before any finals (mic/token error)
		}
		resolveRef.current = null;
	}, []);

	/** Open the Deepgram socket and wire its messages. `gen` guards staleness. */
	const openSocket = useCallback(
		(gen: number, { token, scheme }: { token: string; scheme: string }) => {
			// The subprotocol IS the credential type (the route's mint ladder says
			// which): a grant JWT → "bearer"; the key's own session token → "token".
			const ws = new WebSocket(DG_URL, [scheme, token]);
			wsRef.current = ws;

			ws.addEventListener("open", () => {
				if (gen !== genRef.current) return;
				setSocketOpen(true);
				// Mitigation A: everything captured during the handshake goes out
				// now, in order — Deepgram accepts faster-than-realtime sends.
				for (const frame of pendingRef.current) ws.send(frame);
				pendingRef.current = [];
			});
			ws.addEventListener("message", (ev) => {
				if (gen !== genRef.current) return;
				let msg: any;
				try {
					msg = JSON.parse(ev.data as string);
				} catch {
					return;
				}
				if (msg.type === "Results") {
					const text: string | undefined = msg.channel?.alternatives?.[0]?.transcript;
					// Finals buffer here and reach the state once, at teardown.
					// Keep the latest interim as fallback if no final arrives.
					if (text) {
						if (msg.is_final) {
							bufferRef.current.push(text);
							interimRef.current = "";
						} else {
							interimRef.current = text;
						}
					}
				}
			});
			ws.addEventListener("close", (ev) => {
				if (gen !== genRef.current) return;
				closeInfoRef.current = ev.reason ? `code ${ev.code}: ${ev.reason}` : `code ${ev.code}`;
				setSocketOpen(false);
				cleanup();
			});
		},
		[cleanup],
	);

	const record = useCallback(
		async (no: SurahNo, ayah: number): Promise<string> => {
			if (targetRef.current) return ""; // one take at a time
			const gen = ++genRef.current;
			targetRef.current = { no, ayah };
			bufferRef.current = []; // a fresh run never inherits the last one's finals
			interimRef.current = "";
			peakRef.current = 0;
			setLevel(0);
			setRecPaused(false);
			setSocketOpen(false);
			closeInfoRef.current = "";
			setStates((prev) => ({ ...prev, [key(no, ayah)]: { phase: "recording", transcript: null } }));
			setError(null);

			// The mic is the long pole and gates everything — the token runs
			// concurrently with it (dictation pattern).
			const tokenPromise = fetch("/api/stt/token")
				.then(async (res) => {
					if (!res.ok) throw new Error("STT token unavailable");
					return res.json() as Promise<{ token: string; scheme: string }>;
				});
			tokenPromise.catch(() => {}); // surfaced below; no unhandled rejection
			const micPromise = navigator.mediaDevices.getUserMedia({
				// Recitation, not conversation: Chromium's NS/AGC gate
				// sustained soft voice — raw track for the recite take.
				audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
			});
			let stream: MediaStream;
			try {
				stream = await micPromise;
				if (gen !== genRef.current) {
					for (const track of stream.getTracks()) track.stop();
					return "";
				}
				streamRef.current = stream;

				const { ctx, module } = ensureAudioGraph();
				await module;
				if (ctx.state === "suspended") await ctx.resume();
				if (gen !== genRef.current) return "";

				const worklet = new AudioWorkletNode(ctx, "pcm-capture");
				workletRef.current = worklet;
				worklet.port.onmessage = (e) => {
					const msg = e.data as { type: string; buffer?: ArrayBuffer; rms?: number };
					if (msg.type === "level") {
						const rms = msg.rms ?? 0;
						peakRef.current = Math.max(peakRef.current, rms);
						const now = performance.now();
						if (now - meterTickRef.current > 60) {
							meterTickRef.current = now;
							setLevel(rms);
						}
						return;
					}
					if (msg.type === "audio") {
						const ws = wsRef.current;
						if (ws && ws.readyState === WebSocket.OPEN) ws.send(msg.buffer!);
						// Not OPEN yet (handshake gap) — queue, capped; the open
						// handler flushes in order.
						else {
							pendingRef.current.push(msg.buffer!);
							if (pendingRef.current.length > 256) pendingRef.current.shift();
						}
					}
				};
				const source = ctx.createMediaStreamSource(stream);
				sourceRef.current = source;
				// Recitation gain: raw mic levels sit low; ×8 before the
				// worklet so Deepgram gets a hot signal (clamp lives there).
				const gain = ctx.createGain();
				gain.gain.value = 8;
				gainRef.current = gain;
				source.connect(gain);
				gain.connect(worklet);
				// Pull the graph with silence out (the worklet writes no output).
				worklet.connect(ctx.destination);
			} catch (e) {
				if (gen !== genRef.current) return "";
				const msg =
					e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "SecurityError")
						? "Microphone permission denied"
						: e instanceof Error
							? e.message
							: "mic unavailable";
				setError(msg);
				cleanup();
				return "";
			}
			if (gen !== genRef.current) return "";
			let minted: { token: string; scheme: string };
			try {
				minted = await tokenPromise;
			} catch (e) {
				if (gen !== genRef.current) return "";
				setError(e instanceof Error ? e.message : "token unavailable");
				cleanup();
				return "";
			}
			if (gen !== genRef.current) return "";
			openSocket(gen, minted);

			// The stop button resolves this promise with the final transcript.
			return new Promise<string>((resolve) => {
				resolveRef.current = resolve;
			});
		},
		[openSocket, cleanup],
	);

	/* PAUSE MID-TAKE: muting the tracks keeps the graph (and the worklet's
	 * silence frames) alive, so the Deepgram socket never idles — resume
	 * unmutes at the same point in the recitation. */
	const toggleRecPause = useCallback(() => {
		const tracks = streamRef.current?.getTracks() ?? [];
		if (!tracks.length) return;
		const next = !recPaused;
		for (const t of tracks) t.enabled = !next;
		setRecPaused(next);
	}, [recPaused]);

	const stopRecording = useCallback(() => {
		const gen = genRef.current;
		if (targetRef.current === null) return;

		// Mic dies FIRST — no more audio enqueues (dictate pattern). The
		// per-run nodes die with it; the AudioContext stays (mitigation C).
		for (const track of streamRef.current?.getTracks() ?? []) track.stop();
		streamRef.current = null;
		sourceRef.current?.disconnect();
		sourceRef.current = null;
		gainRef.current?.disconnect();
		gainRef.current = null;
		workletRef.current?.disconnect();
		workletRef.current = null;

		const ws = wsRef.current;
		if (ws && ws.readyState === WebSocket.OPEN) {
			try {
				ws.send(JSON.stringify({ type: "CloseStream" }));
			} catch {
				cleanup();
				return;
			}
			// Deepgram flushes remaining finals then closes; if it never does,
			// the safety net ends the run anyway (dictate pattern).
			safetyRef.current = setTimeout(() => {
				if (gen === genRef.current) cleanup();
			}, 3000);
		} else {
			cleanup();
		}
	}, [cleanup]);

	/** Play the reference recitation for one ayah. */
	const stopSurah = useCallback(() => {
		playAudioRef.current?.pause();
		playAudioRef.current = null;
		setSurahPlaying(false);
		setPlaying(null);
		setPlayPaused(false);
	}, []);
	const playSurah = useCallback(
		(from: number) => {
			const url = RECITATION_BASE + pad3(surahNo) + pad3(from + 1) + ".mp3";
			playAudioRef.current?.pause();
			const a = new Audio(url);
			playAudioRef.current = a;
			a.onended = () => {
				const next = from + 1;
				if (next < surah.ayahs.length) playSurah(next);
				else stopSurah();
			};
			setSurahPlaying(true);
			setPlaying({ no: surahNo, ayah: from + 1 });
			setPlayPaused(false);
			void a.play();
		},
		[surahNo, surah.ayahs.length, stopSurah],
	);
	// Single-ayah playback rides the same Audio ref, so Pause covers both.
	const startPlayback = useCallback((no: SurahNo, ayah: number) => {
		playAudioRef.current?.pause();
		const a = new Audio(RECITATION_BASE + pad3(no) + pad3(ayah) + ".mp3");
		playAudioRef.current = a;
		a.onended = () => {
			if (playAudioRef.current === a) {
				playAudioRef.current = null;
				setPlaying(null);
				setSurahPlaying(false);
				setPlayPaused(false);
			}
		};
		setSurahPlaying(false);
		setPlaying({ no, ayah });
		setPlayPaused(false);
		void a.play();
	}, []);
	const togglePlaybackPause = useCallback(() => {
		const a = playAudioRef.current;
		if (!a) return;
		if (a.paused) {
			void a.play();
			setPlayPaused(false);
		} else {
			a.pause();
			setPlayPaused(true);
		}
	}, []);
	// Unmount stops the chain; switching surah stops it too.
	useEffect(() => stopSurah, [stopSurah]);
	useEffect(() => {
		stopSurah();
	}, [surahNo, stopSurah]);

	const play = useCallback((no: SurahNo, ayah: number) => startPlayback(no, ayah), [startPlayback]);

	/** Recite-along take: swap the Bluetooth headset to handsfree (mic on),
	 * start the reference ayah, and record the user alongside it. */
	const recordAlong = useCallback(
		async (no: SurahNo, ayah: number) => {
			if (targetRef.current) return;
			alongRef.current = true;
			try {
				await fetch("/api/audio/profile", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ mode: "handsfree" }),
				});
			} catch {}
			await new Promise((r) => setTimeout(r, 900));
			startPlayback(no, ayah);
			void record(no, ayah);
		},
		[record, startPlayback],
	);

	// Drop stale results when the surah changes (the machine is per-surah).
	useEffect(() => {
		setStates({});
	}, [surahNo]);

	return (
		<div className="flex h-full min-h-0 flex-col">
			{/* lh-drag: the window-drag band (TopBar's mechanics — native buttons
			 *  auto-carve out); dragging a fullscreen window across monitors. */}
			<header className="lh-drag select-none flex items-baseline gap-x-4 border-b border-border/60 px-4 py-3 md:px-6">
				<h1 className="font-title text-3xl tracking-tight">Tilawah</h1>
				<div className="flex flex-wrap items-center gap-2">
					{SURAHS.map((s) => (
						<button
							key={s.no}
							type="button"
							data-testid={`surah-${s.no}`}
							onClick={() => setSurahNo(s.no)}
							className={cn(
								"rounded-sm border border-border px-2 py-1 text-xs transition-colors hover:bg-accent",
								s.no === surahNo ? "bg-accent text-foreground" : "text-muted-foreground",
							)}
						>
							{s.no} {s.english} <span className="font-mono text-[11px]">({s.ayahs.length})</span>{" "}
							<span className="font-prose">{s.name}</span>
						</button>
					))}
				</div>
				<button
					type="button"
					data-testid="tilawah-colors-toggle"
					onClick={() => setColorsOn((v) => !v)}
					aria-pressed={colorsOn}
					className="rounded-sm border border-border px-2 py-1 text-xs transition-colors hover:bg-accent"
				>
					{colorsOn ? "Colors on" : "Colors off"}
				</button>
				<button
					type="button"
					data-testid="tilawah-play-surah"
					onClick={() => (surahPlaying ? togglePlaybackPause() : playSurah(0))}
					className="rounded-sm border border-border px-2 py-1 text-xs transition-colors hover:bg-accent"
				>
					{surahPlaying ? (playPaused ? `Resume ${surah.english}` : "Pause") : `Play ${surah.english} in order`}
				</button>
				{surahPlaying ? (
					<button
						type="button"
						data-testid="tilawah-reset-surah"
						onClick={stopSurah}
						className="rounded-sm border border-border px-2 py-1 text-xs transition-colors hover:bg-accent"
					>
						Reset
					</button>
				) : null}
			</header>
			<div className="min-h-0 flex-1 overflow-y-auto">
					<div className="mx-auto w-full max-w-5xl px-4 pb-10 pt-4 md:px-6">
					{error ? <p className="mb-2 px-2 text-xs text-muted-foreground/60">{error}</p> : null}
					<ul className="flex flex-col gap-3">
						{surah.ayahs.map((text, i) => {
							const ayah = i + 1;
							const st = stateOf(surah.no, ayah);
							const result = st.transcript === null ? null : score(text, st.transcript);
							return (
								<li key={key(surah.no, ayah)} data-testid={`ayah-${surah.no}-${ayah}`} className="border-l-[3px] border-l-border py-2 pl-3">
									<div className="flex items-baseline gap-x-3">
										<span className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
											{surah.no}:{ayah}
										</span>
										<div className="ml-auto flex gap-2">
											<button
												type="button"
												data-testid={`play-${surah.no}-${ayah}`}
												onClick={() =>
													playing?.no === surah.no && playing?.ayah === ayah
														? togglePlaybackPause()
														: play(surah.no, ayah)
												}
												className="rounded-sm border border-border px-2 py-1 text-xs text-foreground transition-colors hover:bg-accent"
											>
												{playing?.no === surah.no && playing?.ayah === ayah
													? playPaused
														? "Resume"
														: "Pause"
													: "Play"}
											</button>
											{st.phase === "recording" ? (
												<>
													<button
														type="button"
														data-testid={`pause-${surah.no}-${ayah}`}
														onClick={toggleRecPause}
														className="rounded-sm border border-border px-2 py-1 text-xs text-foreground transition-colors hover:bg-accent"
													>
														{recPaused ? "Resume" : "Pause"}
													</button>
													<button
														type="button"
														data-testid={`stop-${surah.no}-${ayah}`}
														onClick={stopRecording}
														className="rounded-sm border border-border px-2 py-1 text-xs text-foreground transition-colors hover:bg-accent"
													>
														Stop
													</button>
												</>
											) : (
												<>
													<button
														type="button"
														data-testid={`record-${surah.no}-${ayah}`}
														onClick={() => void record(surah.no, ayah)}
														className="rounded-sm border border-border px-2 py-1 text-xs text-foreground transition-colors hover:bg-accent"
													>
														Record
													</button>
													<button
														type="button"
														data-testid={`record-along-${surah.no}-${ayah}`}
														onClick={() => void recordAlong(surah.no, ayah)}
														className="rounded-sm border border-border px-2 py-1 text-xs text-foreground transition-colors hover:bg-accent"
													>
														Record w/ play
													</button>
												</>
											)}
										</div>
									</div>
									{st.phase === "recording" ? (
										<div
											data-testid={`meter-${surah.no}-${ayah}`}
											className="mt-1 h-1.5 w-44 overflow-hidden rounded bg-border/40"
											role="meter"
											aria-valuenow={Math.round(level * 100)}
										>
											<div
												className="h-full bg-accent"
												style={{ width: `${Math.min(100, (rmsToMeter(level) / METER_CELLS) * 100)}%` }}
											/>
										</div>
									) : null}
									{st.phase === "recording" ? (
										<p className="mt-1 font-mono text-[11px] text-muted-foreground/70">
											mic {Math.round(level * 100)}% · socket {socketOpen ? "open" : "connecting"}
										</p>
									) : null}
									{/* Owner ask, 2027-01-01: recitation size — 4× the
									 *  old text-lg, wide line-height for madd stretches.
									 *  Cheatsheet colour-coding: exceptions first, then
									 *  rules; legend on the right edge (toggle below). */}
									<p dir="rtl" className="mt-2 font-prose text-[4.5rem] leading-[1.35] text-foreground">
										{!colorsOn
											? text
											: tagAyah(text).map((t, i) =>
											t.cat ? (
												<span
													key={i}
													title={CATEGORY_META[t.cat].label}
													style={{
														color: CATEGORY_META[t.cat].fg,
														backgroundColor: CATEGORY_META[t.cat].fg + "26",
														borderRadius: 4,
														padding: "0 2px",
														boxDecorationBreak: "clone",
													}}
												>
													{t.text}
												</span>
											) : (
												t.text
											),
										)}
									</p>
									{result ? (
										<div className="mt-2 flex flex-col gap-1">
											<p dir="rtl" className="font-prose text-[2rem] leading-relaxed">
												{text.split(/\s+/).map((word, wi) => (
													<span
														key={wi}
														className={cn(result.matched[wi] ? "text-green-500" : "text-red-400")}
													>
														{word}{" "}
													</span>
												))}
											</p>
											<p className="font-mono text-xs text-muted-foreground">
												Heard: {st.transcript === "" ? "(nothing)" : st.transcript}
											</p>
											<p className="font-mono text-[11px] uppercase tracking-widest text-muted-foreground/60">
												Score {Math.round(result.accuracy * 100)}%
											</p>
										</div>
									) : null}
								</li>
							);
						})}
					</ul>
					</div>
				</div>
				{/* Cheatsheet legend — right edge, toggleable. Exceptions
				 *  first, then rules (the order the colours are explained in). */}
				<aside
					data-testid="tilawah-legend"
					className="fixed right-0 top-24 z-40 max-h-[70vh] w-64 overflow-y-auto rounded-l-md border border-border bg-card p-3 text-xs shadow-lg"
					style={{ right: legendOpen ? 0 : -256 }}
					hidden={!legendOpen}
				>
					<p className="font-title text-sm mb-2">Tilawah legend</p>
					{(["Exceptions", "Rules"] as const).map((section, si) => (
						<div key={section} className="mb-3">
							<p className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground mb-1">
								{section}
							</p>
							<ul className="flex flex-col gap-1">
								{(si === 0 ? EXCEPTION_CATS : RULE_CATS).map((cat: TagCategory) => (
									<li key={cat} className="flex items-center gap-2">
										<span
											className="inline-block h-3 w-3 shrink-0 rounded-sm"
											style={{ backgroundColor: CATEGORY_META[cat].fg }}
										/>
										{CATEGORY_META[cat].label}
									</li>
								))}
							</ul>
						</div>
					))}
				</aside>
				<button
					type="button"
					data-testid="tilawah-legend-toggle"
					onClick={() => setLegendOpen((v) => !v)}
					aria-expanded={legendOpen}
					className="fixed top-24 z-50 rounded-l-sm border border-border bg-card px-1 py-2 text-xs [writing-mode:vertical-rl]"
					style={{ right: legendOpen ? 256 : 0 }}
				>
					{legendOpen ? "▸ Close" : "◂ Legend"}
				</button>
			</div>
		);
	}