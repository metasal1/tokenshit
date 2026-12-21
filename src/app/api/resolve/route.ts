import { type NextRequest } from "next/server";
import { apiFetch } from "@/lib/api";

export const dynamic = "force-dynamic";

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * GET /api/resolve?mint= | ?ref=
 * Tokens.xyz requires mint or ref. Missing/invalid params return 400.
 */
export async function GET(request: NextRequest) {
  const ref = (request.nextUrl.searchParams.get("ref") || "").trim();
  const mint = (request.nextUrl.searchParams.get("mint") || "").trim();

  if (!ref && !mint) {
    return Response.json(
      {
        error: "mint or ref is required",
        code: "MISSING_PARAM",
      },
      { status: 400 }
    );
  }
  if (mint && !MINT_RE.test(mint)) {
    return Response.json(
      { error: "invalid mint", code: "INVALID_MINT" },
      { status: 400 }
    );
  }
  if (ref && ref.length > 200) {
    return Response.json(
      { error: "invalid ref", code: "INVALID_REF" },
      { status: 400 }
    );
  }

  const params = new URLSearchParams();
  if (ref) params.set("ref", ref);
  if (mint) params.set("mint", mint);
  try {
    const data = await apiFetch(`/assets/resolve?${params}`);
    return Response.json(data);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const upstream400 = /Tokens\.xyz API 400/.test(msg);
    const upstream404 = /Tokens\.xyz API 404/.test(msg);
    return Response.json(
      { error: msg },
      { status: upstream400 ? 400 : upstream404 ? 404 : 502 }
    );
  }
}
