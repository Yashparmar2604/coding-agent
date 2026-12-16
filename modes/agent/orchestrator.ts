import { isCancel, text } from "@clack/prompts";
import chalk from "chalk";
import { defaultAgentConfig } from "./types";
import { ActionTracker } from "./action-tracker";
import { ToolExecutor } from "./tool-executor";
import { createAgentTools } from "./agent-tools";
import { stepCountIs, ToolLoopAgent } from "ai";
import { getAgentModal } from "../../ai";
import { renderTerminalMarkdown } from "../../tui/terminal-md";
import { runApprovalFlow } from "./approval";
import { saveSession } from "./session-store";
import { createInterruptController } from "./cancellation";

export interface AgentRunResult {
    response: string;
    applied: boolean;
    errors: string[];
    cancelled?: boolean;
}

export async function runAgentMode(options: {
    prompt?: string;
    json?: boolean;
    saveSession?: boolean;
    approveAll?: boolean;
    allowShellExecution?: boolean;
} = {}): Promise<AgentRunResult | undefined> {
    if (!options.json) console.log(chalk.bold("\n🤖 Agent Mode\n"));

    const goal = options.prompt ?? await text({
        message: "What would you like agent to do",
        placeholder: "Concrete task for this codebase"
    });

    if (isCancel(goal) || !goal.trim()) return;

    const config = defaultAgentConfig();
    if (options.allowShellExecution === false) config.tools.allowShellExecution = false;
    const tracker = new ActionTracker();
    const executor = new ToolExecutor(tracker, config);
    const tools = createAgentTools(executor);

    const agent = new ToolLoopAgent({
        model: getAgentModal(),
        stopWhen: stepCountIs(40),
        instructions: [
            `Workspace root: ${config.codebasePath}`,
            "All mutations are staged until approval.",
            ...(options.allowShellExecution === false
                ? ["Shell execution is disabled for this request."]
                : []),
        ].join("\n"),
        tools,
    })

    const interruption = createInterruptController();
    let result;
    try {
        result = await agent.generate({
            prompt: goal.trim(),
            abortSignal: interruption.signal,
            onStepFinish: ({ toolCalls }) => {
                if (options.json) return;
                for (const tc of toolCalls) {
                    const preview = JSON.stringify(tc.input).slice(0, 160);
                    console.log(
                        chalk.green("  ✓"),
                        chalk.bold(String(tc.toolName)),
                        chalk.dim(preview + (preview.length >= 160 ? "..." : "")),
                    );
                }
            },
        });
    } catch (error) {
        if (interruption.signal.aborted) {
            if (options.json) console.log(JSON.stringify({ cancelled: true }));
            else console.log(chalk.yellow("\nRequest cancelled. Staged changes were discarded.\n"));
            return { response: "", applied: false, errors: [], cancelled: true };
        }
        throw error;
    } finally {
        interruption.dispose();
    }
    if (interruption.signal.aborted) {
        if (options.json) console.log(JSON.stringify({ cancelled: true }));
        else console.log(chalk.yellow("\nRequest cancelled. Staged changes were discarded.\n"));
        return { response: "", applied: false, errors: [], cancelled: true };
    }

    if (!options.json && result.text?.trim()) console.log(renderTerminalMarkdown(result.text));

    const ok = await runApprovalFlow(tracker, {
        approveAll: options.approveAll,
        silent: options.json,
    });
    if (!ok) {
        executor.clearStaging();
        const session = options.saveSession
            ? saveSession({
                workspace: config.codebasePath,
                prompt: goal.trim(),
                response: result.text ?? "",
                applied: false,
            })
            : undefined;
        if (options.json) console.log(JSON.stringify({
            response: result.text ?? "",
            applied: false,
            sessionId: session?.id,
        }));
        else if (session) console.log(chalk.dim(`Session saved: ${session.id}`));
        return { response: result.text ?? "", applied: false, errors: [] };
    }

    const { errors, outputs } = executor.applyApprovedFromTracker();
    const session = options.saveSession
        ? saveSession({
            workspace: config.codebasePath,
            prompt: goal.trim(),
            response: result.text ?? "",
            applied: errors.length === 0,
        })
        : undefined;

    if (options.json) {
        console.log(JSON.stringify({
            response: result.text ?? "",
            applied: errors.length === 0,
            errors,
            commandOutput: outputs,
            sessionId: session?.id,
        }));
    } else {
        for (const output of outputs) console.log(`\n${output}\n`);
        if (session) console.log(chalk.dim(`Session saved: ${session.id}`));
    }
    if (!options.json && errors.length) {
        console.log(chalk.red("\nSome operations reported errors:\n"));
        for (const e of errors) console.log(chalk.red(`  • ${e}`));
    } else if (!options.json) {
        console.log(chalk.green('\n✓ Applied.\n'));
    }

    executor.clearStaging()
    return { response: result.text ?? "", applied: errors.length === 0, errors };
}