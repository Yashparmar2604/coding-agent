import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("SIGINT aborts an in-flight operation through the shared signal", () => {
    const script = [
        'import { createInterruptController } from "./modes/agent/cancellation.ts";',
        "const interruption = createInterruptController();",
        'process.emit("SIGINT");',
        "if (!interruption.signal.aborted) process.exitCode = 1;",
        "interruption.dispose();",
    ].join("\n");
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
        cwd: process.cwd(),
        encoding: "utf8",
    });

    assert.equal(result.status, 0, result.stderr);
});
