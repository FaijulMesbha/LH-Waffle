import { redirect } from "next/navigation";
import { isGuestMode } from "@/src/server";
import { TilawahSurface } from "@/components/tilawah/surface";

// TILAWAH: recitation practice — pick a surah (42 / 43) and an ayah, play the
// reference recitation, record your voice, transcribe it with Deepgram, and
// score word-match against the ayah text. The page is a thin server shell;
// the surface owns all state in memory (no persistence, no history).
export const dynamic = "force-dynamic";

export default function TilawahPage() {
	// GUEST SESSION: practice rides the owner's mic/Deepgram setup — the guest lands on /graph.
	if (isGuestMode()) redirect("/graph");
	return <TilawahSurface />;
}