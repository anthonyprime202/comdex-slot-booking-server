import { ApiError } from "../shared/api-error";
import { normalizeGstin } from "./gstin";

type Fields = Record<string, unknown>;
type Endpoint = "verify" | "health-score" | "risk-score" | "filing";

function record(value: unknown): Fields | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : null;
}

function string(value: unknown) {
  return typeof value === "string" ? value.trim() || null : null;
}

function textList(value: unknown) {
  return Array.isArray(value) ? value.flatMap((item) => string(item) ?? []) : null;
}

function numberInRange(value: unknown, max = 100) {
  return typeof value === "number" && value >= 0 && value <= max ? value : null;
}

function date(value: unknown) {
  const match = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(string(value) ?? "");
  if (!match) return null;
  const iso = `${match[3]}-${match[2]}-${match[1]}`;
  const parsed = new Date(iso);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(iso)
    ? iso
    : null;
}

function providerUnavailable() {
  return new ApiError(502, "GST_PROVIDER_UNAVAILABLE", "GST records are temporarily unavailable.");
}

async function fetchGstData(endpoint: Endpoint, gstin: string, key: string) {
  let response: Response;
  try {
    response = await fetch(`https://gstin.cloud/api/v1/${endpoint}/${gstin}`, {
      headers: { "X-API-Key": key, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw providerUnavailable();
  }

  if (endpoint === "verify" && response.status === 404) {
    throw new ApiError(404, "GSTIN_NOT_FOUND", "GSTIN was not found in GST records.");
  }
  if ([401, 402, 403, 429, 503].includes(response.status)) {
    throw new ApiError(503, "GST_PROVIDER_UNAVAILABLE", "GST verification is temporarily unavailable.");
  }
  if (!response.ok) throw providerUnavailable();

  const envelope = record(await response.json().catch(() => null));
  const data = record(envelope?.data);
  const returnedGstin = endpoint === "verify" ? data?.gstin : envelope?.gstin;
  if (envelope?.success !== true || !data || returnedGstin !== gstin) {
    throw providerUnavailable();
  }

  return { data, cached: envelope.cached === true };
}

function healthScore(data: Fields) {
  const score = numberInRange(data.score);
  return score === null ? null : { score, rating: string(data.rating) };
}

function vendorRisk(data: Fields) {
  const score = numberInRange(data.score);
  return score === null ? null : {
    score,
    level: string(data.level),
    recommendation: string(data.recommendation),
  };
}

function filingHistory(data: Fields) {
  const financialYear = string(data.financial_year);
  if (!financialYear || !Array.isArray(data.periods)) return null;

  return {
    financialYear,
    expectedReturnTypes: textList(data.expected_return_types),
    totalExpected: numberInRange(data.total_expected, Number.MAX_SAFE_INTEGER),
    totalFiled: numberInRange(data.total_filed, Number.MAX_SAFE_INTEGER),
    compliancePercent: numberInRange(data.compliance_percent),
    onTimePercent: null,
    periods: data.periods.flatMap((item) => {
      const period = record(item);
      const returnPeriod = string(period?.return_period);
      if (!returnPeriod || !/^(0[1-9]|1[0-2])\d{4}$/.test(returnPeriod) ||
          !Array.isArray(period?.returns)) return [];

      return [{
        returnPeriod,
        returns: period.returns.flatMap((item) => {
          const entry = record(item);
          const returnType = string(entry?.return_type);
          return returnType ? [{
            returnType,
            filedOn: date(entry?.date_of_filing),
            status: string(entry?.status),
          }] : [];
        }),
      }];
    }),
  };
}

const indiaCalendar = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

async function loadVerification(gstin: string, key: string) {
  const verification = await fetchGstData("verify", gstin, key);
  const data = verification.data;
  const status = string(data.status);
  const legalName = string(data.legal_name);
  if (!status || !legalName) throw providerUnavailable();

  const [health, risk, filing] = await Promise.all([
    fetchGstData("health-score", gstin, key).catch(() => null),
    fetchGstData("risk-score", gstin, key).catch(() => null),
    fetchGstData("filing", gstin, key).catch(() => null),
  ]);

  const checkedAt = new Date();
  const today = indiaCalendar.formatToParts(checkedAt);
  const year = Number(today.find((part) => part.type === "year")?.value);
  const month = today.find((part) => part.type === "month")?.value;
  const day = today.find((part) => part.type === "day")?.value;
  const registeredOn = date(data.registration_date);
  const tradeName = string(data.trade_name);
  const active = status.toLowerCase() === "active";
  const riskDetails = risk && vendorRisk(risk.data);
  const riskLevel = riskDetails?.level?.toLowerCase();
  const criteria = {
    active,
    registeredAtLeastTwoYears: registeredOn === null ? null : registeredOn <= `${year - 2}-${month}-${day}`,
    filingOnTimeAtLeast75Percent: null,
    lowVendorRisk: riskLevel ? riskLevel === "low risk" : null,
  };

  return {
    gstin,
    checkedAt: checkedAt.toISOString(),
    registrationCached: verification.cached,
    registration: {
      legalName,
      tradeName,
      firmName: tradeName ?? legalName,
      status,
      active,
      registeredOn,
      taxpayerType: string(data.taxpayer_type),
      constitution: string(data.constitution),
      pan: string(data.pan),
    },
    address: {
      principalAddress: string(data.address),
      district: string(data.district),
      state: string(data.state),
      stateCode: string(data.state_code),
      pincode: string(data.pincode),
      stateJurisdiction: null,
      centreJurisdiction: null,
    },
    natureOfBusiness: textList(data.nature_of_business),
    hsnSac: null,
    healthScore: health && healthScore(health.data),
    vendorRisk: riskDetails,
    filingHistory: filing && filingHistory(filing.data),
    eligibility: {
      status: Object.values(criteria).includes(false) ? "ineligible" : "undetermined",
      criteria,
    },
  };
}

// Each new lookup can consume four calls from the provider's 60/minute allowance.
const lookupStarts: number[] = [];
const pending = new Map<string, ReturnType<typeof loadVerification>>();

export async function verifyBusiness(input: string) {
  const gstin = normalizeGstin(input);
  const key = Bun.env.GSTIN_API_KEY?.trim();
  if (!key) {
    throw new ApiError(503, "GST_VERIFICATION_NOT_CONFIGURED", "GST verification is unavailable.");
  }

  const existing = pending.get(gstin);
  if (existing) return existing;

  const now = Date.now();
  while (lookupStarts.length && lookupStarts[0]! <= now - 60_000) lookupStarts.shift();
  if (lookupStarts.length >= 15) {
    throw new ApiError(429, "GST_VERIFICATION_RATE_LIMITED", "Too many GST lookups. Try again shortly.");
  }

  lookupStarts.push(now);
  const lookup = loadVerification(gstin, key).finally(() => pending.delete(gstin));
  pending.set(gstin, lookup);
  return lookup;
}
