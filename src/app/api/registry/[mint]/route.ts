import { getRegistry } from "@/lib/registry";

/** One registry row by mint (served from the cached full registry). */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ mint: string }> }
) {
  const { mint } = await params;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) {
    return Response.json({ error: "Invalid mint" }, { status: 400 });
  }
  try {
    const snap = await getRegistry();
    const item = snap.items.find((i) => i.mint === mint);
    if (!item) {
      return Response.json({ error: "Asset not in registry" }, { status: 404 });
    }
    return Response.json(
      { ...item, generatedAt: snap.generatedAt, syncedAt: snap.syncedAt },
      {
        headers: {
          "Cache-Control": "public, s-maxage=300, stale-while-revalidate=900",
        },
      }
    );
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 502 });
  }
}
