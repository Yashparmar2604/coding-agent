import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { ActionTracker } from "./action-tracker.ts";
import { ToolExecutor } from "./tool-executor.ts";
import { defaultAgentConfig } from "./types.ts";

test("stages a patch without writing until approval", () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "ai-cli-test-"));
    try {
        writeFileSync(path.join(workspace, "sample.txt"), "alpha\nbeta\n");
        const tracker = new ActionTracker();
        const executor = new ToolExecutor(tracker, defaultAgentConfig(workspace));

        executor.applyFilePatch(
            "sample.txt",
            "--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n alpha\n-beta\n+gamma\n",
        );

        assert.equal(readFileSync(path.join(workspace, "sample.txt"), "utf8"), "alpha\nbeta\n");
        const action = tracker.getPendingMutations()[0];
        assert.ok(action);
        tracker.updateStatus(action.id, "approved", true);
        assert.deepEqual(executor.applyApprovedFromTracker().errors, []);
        assert.equal(readFileSync(path.join(workspace, "sample.txt"), "utf8"), "alpha\ngamma\n");
        writeFileSync(path.join(workspace, "sample.txt"), "outside change\n");
        assert.throws(() => executor.undoLastApplied(), /changed after the approved operation/);
        writeFileSync(path.join(workspace, "sample.txt"), "alpha\ngamma\n");
        executor.undoLastApplied();
        assert.equal(readFileSync(path.join(workspace, "sample.txt"), "utf8"), "alpha\nbeta\n");
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("rejects patches that do not match and does not stage a mutation", () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "ai-cli-test-"));
    try {
        writeFileSync(path.join(workspace, "sample.txt"), "alpha\n");
        const tracker = new ActionTracker();
        const executor = new ToolExecutor(tracker, defaultAgentConfig(workspace));

        assert.throws(
            () => executor.applyFilePatch("sample.txt", "--- a\n+++ b\n@@ -1 +1 @@\n-missing\n+new\n"),
            /did not apply cleanly/,
        );
        assert.equal(tracker.getPendingMutations().length, 0);
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});

test("reports Git status and staged diff for a workspace repository", () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "ai-cli-git-test-"));
    try {
        const initialized = spawnSync("git", ["init", "--quiet"], {
            cwd: workspace,
            encoding: "utf8",
        });
        assert.equal(initialized.status, 0, initialized.stderr);
        writeFileSync(path.join(workspace, "sample.txt"), "hello git\n");
        const tracker = new ActionTracker();
        const executor = new ToolExecutor(tracker, defaultAgentConfig(workspace));

        assert.match(executor.gitStatus(), /sample\.txt/);
        const staged = spawnSync("git", ["add", "sample.txt"], {
            cwd: workspace,
            encoding: "utf8",
        });
        assert.equal(staged.status, 0, staged.stderr);
        assert.match(executor.gitDiff(), /hello git/);
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});
