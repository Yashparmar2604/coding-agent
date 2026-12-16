import assert from "node:assert/strict";
import test from "node:test";
import { executeSelectedSteps } from "./execute-steps.ts";

test("executes every selected step in order and reports each response", async () => {
    const executed = [];
    const responses = [];

    await executeSelectedSteps(
        ["first", "second", "third"],
        async (step) => {
            executed.push(step);
            return `done: ${step}`;
        },
        (response) => responses.push(response),
    );

    assert.deepEqual(executed, ["first", "second", "third"]);
    assert.deepEqual(responses, ["done: first", "done: second", "done: third"]);
});

test("stops subsequent steps when execution fails", async () => {
    const executed = [];
    await assert.rejects(
        executeSelectedSteps(["first", "failure", "last"], async (step) => {
            executed.push(step);
            if (step === "failure") throw new Error("step failed");
            return undefined;
        }, () => {}),
        /step failed/,
    );
    assert.deepEqual(executed, ["first", "failure"]);
});
