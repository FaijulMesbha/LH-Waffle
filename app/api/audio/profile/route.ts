/**
 * Toggle the Bluetooth headset between A2DP (high-quality playback, no mic)
 * and HSP/HFP "handsfree" (mic + playback) so the tilawah "recite along"
 * mode can capture the mic while the reference ayah plays through the
 * headset. Linux/PipeWire via pactl; no-ops cleanly when no bluez card.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function POST(req: Request) {
	let mode = "handsfree";
	try {
		const body = (await req.json()) as { mode?: string };
		if (body?.mode === "a2dp") mode = "a2dp";
	} catch {}
	try {
		const { stdout: short } = await run("pactl", ["list", "short", "cards"]);
		const card = short
			.split("\n")
			.map((line) => line.split("\t")[1] ?? "")
			.find((name) => name.startsWith("bluez_card."));
		if (!card) return Response.json({ ok: false, message: "No Bluetooth headset card" });
		const { stdout: info } = await run("pactl", ["list", "cards"]);
		const has = (p: string) => new RegExp(`^\\s*${p}:`, "m").test(info);
		const profile =
			mode === "handsfree"
				? has("headset-head-unit")
					? "headset-head-unit"
					: has("headset-head-unit-cvsd")
						? "headset-head-unit-cvsd"
						: null
				: has("a2dp-sink")
					? "a2dp-sink"
					: has("a2dp-sink-aac")
						? "a2dp-sink-aac"
						: has("a2dp-sink-sbc")
							? "a2dp-sink-sbc"
							: null;
		if (!profile) return Response.json({ ok: false, message: `No ${mode} profile on ${card}` });
		await run("pactl", ["set-card-profile", card, profile]);
		return Response.json({ ok: true, card, profile });
	} catch (e) {
		return Response.json({ ok: false, message: e instanceof Error ? e.message : "pactl failed" }, { status: 500 });
	}
}
