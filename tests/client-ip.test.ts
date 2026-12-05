import { afterEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { clientIp } from "@/server/http";

const req = (headers: Record<string, string>) => new NextRequest("http://localhost/api/auth/login", { headers });
const prev = process.env.CLIENT_IP_HEADER;
afterEach(() => {
  if (prev === undefined) delete process.env.CLIENT_IP_HEADER;
  else process.env.CLIENT_IP_HEADER = prev;
});

describe("clientIp", () => {
  it("default (VPS behind Caddy): first X-Forwarded-For entry, then X-Real-IP", () => {
    delete process.env.CLIENT_IP_HEADER;
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }))).toBe("203.0.113.7");
    expect(clientIp(req({ "x-real-ip": "198.51.100.2" }))).toBe("198.51.100.2");
    expect(clientIp(req({}))).toBeNull();
  });

  it("CLIENT_IP_HEADER (Render): the platform header wins over a spoofed X-Forwarded-For", () => {
    process.env.CLIENT_IP_HEADER = "True-Client-IP";
    const spoofed = { "x-forwarded-for": "10.9.9.9, 203.0.113.7", "true-client-ip": "203.0.113.7" };
    expect(clientIp(req(spoofed))).toBe("203.0.113.7");
    // Different spoofed X-Forwarded-For values map to the same real IP (same rate-limit bucket).
    expect(clientIp(req({ ...spoofed, "x-forwarded-for": "10.1.1.1, 203.0.113.7" }))).toBe("203.0.113.7");
  });

  it("CLIENT_IP_HEADER set but header absent → previous behaviour; invalid names are ignored", () => {
    process.env.CLIENT_IP_HEADER = "true-client-ip";
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.9" }))).toBe("203.0.113.9");
    process.env.CLIENT_IP_HEADER = "bad header:name";
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.10" }))).toBe("203.0.113.10");
  });
});
