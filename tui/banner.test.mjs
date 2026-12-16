import assert from "node:assert/strict";
import test from "node:test";
import { createBanner } from "./banner.ts";

test("renders the startup banner from the bundled font", () => {
    const banner = createBanner();
    assert.ok(banner.trim().length > 0);
    assert.ok(banner.includes("\n"));
});
