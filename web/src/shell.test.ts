import { expect, test } from "vitest";
import { coarse, report } from "./report";
import { fault, forPhone } from "./shell";

test("an error's cause names the fault; anything else is unknown", () => {
  expect(fault(new Error("x", { cause: "missing" }))).toBe("missing");
  expect(fault(new Error("x", { cause: "toString" }))).toBe("unknown");
  expect(fault(new Error("x", { cause: new Error("y") }))).toBe("unknown");
  expect(fault("offline")).toBe("unknown");
});

test("phones and touch-only tablets are offered the page for a computer; hybrids and computers are not", () => {
  expect(forPhone(false, 5, 390), "phone").toBe(true);
  expect(forPhone(true, 5, 412), "phone with a pen").toBe(true);
  expect(forPhone(false, 5, 820), "tablet without a trackpad").toBe(true);
  expect(forPhone(true, 5, 820), "tablet with a trackpad").toBe(false);
  expect(forPhone(true, 10, 1080), "laptop with a touch screen").toBe(false);
  expect(forPhone(true, 0, 900), "computer").toBe(false);
});

test("a bug report names the browser and system only coarsely", () => {
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
  const webkit = "AppleWebKit/605.1.15 (KHTML, like Gecko)";
  expect(coarse(`${mac} ${webkit} Version/26.6 Safari/605.1.15`)).toBe("Safari 26 on macOS");
  const chrome = "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
  const windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
  expect(coarse(`${windows} ${chrome}`)).toBe("Chrome 143 on Windows");
  expect(coarse(`${windows} ${chrome} Edg/143.0.3650.1`)).toBe("Edge 143 on Windows");
  expect(coarse("curl/8")).toBe("Unknown browser on an unknown system");
  expect(report("alpha 1", "curl/8", "missing: /a.glb: HTTP 404")).toContain(
    "Message: missing: /a.glb: HTTP 404\n",
  );
});
