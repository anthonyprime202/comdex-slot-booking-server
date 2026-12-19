const prefix = "base64url_";

export function encodePasswordHash(hash: string) {
  return prefix + Buffer.from(hash, "utf8").toString("base64url");
}

export function decodePasswordHash(value: string | undefined) {
  if (!value?.startsWith(prefix)) return value;
  const encoded = value.slice(prefix.length);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return undefined;
  const hash = Buffer.from(encoded, "base64url").toString("utf8");
  return encodePasswordHash(hash) === value ? hash : undefined;
}
