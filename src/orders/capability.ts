import { createHash, timingSafeEqual } from "node:crypto";
import { ApiError } from "../shared/api-error";

export function cancellationHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
export function requireCancellationToken(
  hash: string | undefined,
  token?: string,
) {
  if (
    !hash ||
    !token ||
    !/^[a-f0-9]{64}$/.test(token) ||
    !timingSafeEqual(
      Buffer.from(hash, "hex"),
      Buffer.from(cancellationHash(token), "hex"),
    )
  ) {
    throw new ApiError(
      403,
      "INVALID_CANCELLATION_TOKEN",
      "A valid checkout cancellation token is required.",
    );
  }
}
