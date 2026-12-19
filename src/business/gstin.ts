import { ApiError } from "../shared/api-error";

export function normalizeGstin(input: string): string {
  const gstin = input.trim().toUpperCase();

  const pattern =
    /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

  if (!pattern.test(gstin)) {
    throw new ApiError(
      400,
      "INVALID_GSTIN",
      "Invalid GSTIN format."
    );
  }

  const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

  let factor = 2;
  let sum = 0;

  for (let i = 13; i >= 0; i--) {
    const value = chars.indexOf(gstin[i]!) * factor;

    sum += Math.floor(value / 36) + (value % 36);
    factor = factor === 2 ? 1 : 2;
  }

  const checksum = chars[(36 - (sum % 36)) % 36];

  if (gstin[14] !== checksum) {
    throw new ApiError(
      400,
      "INVALID_GSTIN",
      "Invalid GSTIN checksum."
    );
  }

  return gstin;
}
