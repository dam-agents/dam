export async function responseError(
  res: Response,
  action: "upload" | "download",
): Promise<{ code: string | null; message: string }> {
  const text = await res.text().catch(() => "");
  const fallback = text || res.statusText || `${action} failed (${res.status})`;
  try {
    const body = JSON.parse(text) as { error?: unknown; message?: unknown };
    const said = body.message ?? body.error;
    return {
      code: typeof body.error === "string" ? body.error : null,
      message: typeof said === "string" && said ? said : fallback,
    };
  } catch {
    return { code: null, message: fallback };
  }
}
