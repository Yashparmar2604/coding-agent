import assert from "node:assert/strict";
import test from "node:test";
import { ActionTracker } from "./action-tracker.ts";
import { runApprovalFlow } from "./approval.ts";

function pendingFileChange() {
    const tracker = new ActionTracker();
    const action = tracker.log({
        type: "file_create",
        path: "new.txt",
        details: { after: "content" },
        status: "pending",
    });
    return { tracker, action };
}

test("JSON-safe approval rejects staged changes unless explicit approval is requested", async () => {
    const { tracker, action } = pendingFileChange();

    assert.equal(await runApprovalFlow(tracker, { silent: true }), false);
    assert.equal(tracker.getActions()[0]?.status, "rejected");
    assert.equal(action.userApproved, false);
});

test("explicit automation approval approves every pending mutation", async () => {
    const { tracker, action } = pendingFileChange();

    assert.equal(await runApprovalFlow(tracker, { silent: true, approveAll: true }), true);
    assert.equal(action.status, "approved");
    assert.equal(action.userApproved, true);
});
