export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } })
}

export function refused(code: string, message: string, fix: string, status: number): Response {
  return json({ code, message, fix }, status)
}
