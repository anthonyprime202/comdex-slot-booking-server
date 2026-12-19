export function isAdminPath(request: Request) {
  const path = new URL(request.url).pathname;
  return path === "/api/admin" || path.startsWith("/api/admin/");
}
