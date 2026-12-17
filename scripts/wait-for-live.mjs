import { readFile, writeFile } from "node:fs/promises";

export async function waitForLive(ids, timeout = 10 * 60 * 1000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(
        `https://farhanbalouch.com/publish-receipts.json?t=${Date.now()}`,
        { cache: "no-store", signal: AbortSignal.timeout(15000) },
      );
      const live = await response.json();
      if (Array.isArray(live) && ids.every((id) => live.includes(id))) return;
    } catch {
      /* Deployment is still building. */
    }
    await new Promise((resolve) => setTimeout(resolve, 15000));
  }
  throw new Error(
    "The production update is not live yet. Notifications were not sent. Check Vercel, then retry this notification step.",
  );
}

if (process.argv[1]?.endsWith("wait-for-live.mjs")) {
  const { notify } = await import("./notify-onesignal.mjs");
  const notes = JSON.parse(
    await readFile(process.argv[2] || "content/studio-notifications.json", "utf8"),
  );
  if (notes.length) {
    await waitForLive(notes.map((n) => n.id));
    const resultsPath = "content/studio-results.json";
    const results = JSON.parse(await readFile(resultsPath, "utf8"));
    for (const note of notes) {
      const entry = results.find((item) => item.id === note.id);
      if (!entry) continue;
      try {
        const response = await notify(note);
        entry.notificationStatus = response.status === "no-recipients" ? "no-recipients" : "accepted";
        entry.notificationMessage = response.status === "no-recipients"
          ? "No active push subscribers at publish time."
          : "OneSignal accepted the notification request. Device delivery is not individually confirmed.";
      } catch (error) {
        entry.notificationStatus = "failed";
        entry.notificationMessage = String(error?.message || error).slice(0, 500);
      }
      entry.notificationUpdatedAt = new Date().toISOString();
    }
    await writeFile(resultsPath, JSON.stringify(results, null, 2) + "\n");
  }
}
