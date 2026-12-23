import { expect, spyOn, test } from "bun:test";
import { app } from "../src/app";

const gstin = "27AAAAA0000A1Z2";

function verify(value: string) {
  return app.handle(new Request("http://localhost/api/business/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ gstin: value }),
  }));
}

test("checkout verification shares lookups and preserves the distinction between filed and on time", async () => {
  const savedKey = Bun.env.GSTIN_API_KEY;
  Bun.env.GSTIN_API_KEY = "test-only";
  const fetchResponse = async (...[input, init]: Parameters<typeof fetch>) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://gstin.cloud");
    expect(new Headers(init?.headers).get("X-API-Key")).toBe("test-only");
    const endpoint = url.pathname.split("/")[3];
    const data = {
      verify: {
        gstin,
        status: "Active",
        legal_name: "Example Ltd",
        registration_date: "01/07/2017",
      },
      "risk-score": { score: 83, level: "Low Risk" },
      filing: {
        financial_year: "2026-27",
        total_expected: 12,
        total_filed: 11,
        compliance_percent: 92,
        periods: [{
          return_period: "062026",
          returns: [{ return_type: "GSTR3B", date_of_filing: "20-07-2026", status: "Filed" }],
        }],
      },
    };
    if (endpoint === "health-score") return new Response(null, { status: 502 });
    return Response.json({ success: true, sandbox: true, gstin, data: data[endpoint as keyof typeof data] });
  };
  const fetchMock = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(fetchResponse, { preconnect: fetch.preconnect }),
  );

  try {
    const invalid = await verify("22AAAAA0000A1Z5");
    expect(invalid.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();

    const [response, duplicate] = await Promise.all([verify(gstin), verify(" 27aaaaa0000a1z2 ")]);
    expect(response.status).toBe(200);
    expect(duplicate.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const result = await response.json();
    expect(await duplicate.json()).toEqual(result);
    expect(result).not.toHaveProperty("sandbox");
    expect(result).toMatchObject({
      gstin,
      registration: { active: true, firmName: "Example Ltd", registeredOn: "2017-07-01" },
      healthScore: null,
      vendorRisk: { score: 83, level: "Low Risk" },
      hsnSac: null,
      filingHistory: {
        compliancePercent: 92,
        onTimePercent: null,
        periods: [{
          returnPeriod: "062026",
          returns: [{ returnType: "GSTR3B", filedOn: "2026-07-20", status: "Filed" }],
        }],
      },
      eligibility: {
        status: "undetermined",
        criteria: { filingOnTimeAtLeast75Percent: null, lowVendorRisk: true },
      },
    });

    fetchMock.mockClear();
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }));
    const missing = await verify(gstin);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "GSTIN_NOT_FOUND" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally {
    fetchMock.mockRestore();
    if (savedKey === undefined) delete Bun.env.GSTIN_API_KEY;
    else Bun.env.GSTIN_API_KEY = savedKey;
  }
});
