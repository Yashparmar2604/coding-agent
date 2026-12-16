import { confirm, isCancel, text } from "@clack/prompts";
import type { PlanStep } from "./types";
import { genratePlan } from "./planner";
import { printPlan, selectSteps } from "./selection";
import { defaultAgentConfig } from "../agent/types";
import { ActionTracker } from "../agent/action-tracker";
import { ToolExecutor } from "../agent/tool-executor";
import { createAgentTools } from "../agent/agent-tools";
import { createWebTools } from "./web-tools";
import chalk from "chalk";
import { stepCountIs, ToolLoopAgent } from "ai";
import { getAgentModal } from "../../ai";
import { renderTerminalMarkdown } from "../../tui/terminal-md";
import { runApprovalFlow } from "../agent/approval";
import { createInterruptController } from "../agent/cancellation";
import { executeSelectedSteps } from "./execute-steps";


function stepPrompt(goal: string, step: PlanStep): string {
  return [`Goal: ${goal}`, `Step: ${step.title}`, step.description].join('\n');
}


export async function runPlanMode(): Promise<void> {
    console.log(chalk.bold("\n🧭 Plan Mode\n"));

    const goal = await text({ message: "What is your goal?" });
    if (isCancel(goal) || !goal.trim()) return;

    const config = defaultAgentConfig();
    const tracker = new ActionTracker();
    const executor = new ToolExecutor(tracker, config);
    const interruption = createInterruptController();
    try {
        const plan = await genratePlan(goal, interruption.signal);
        if (interruption.signal.aborted) {
            console.log(chalk.yellow("\nPlan cancelled. Staged changes were discarded.\n"));
            return;
        }

        printPlan(plan);
        const selected = await selectSteps(plan);
        if (selected.length === 0) return;

        const proceed = await confirm({
            message: `Execute ${selected.length} step(s)`,
            initialValue: true,
        });
        if (isCancel(proceed) || !proceed) return;

        const tools = {
            ...createAgentTools(executor),
            ...createWebTools(tracker),
        };

        await executeSelectedSteps(
            selected,
            async (step) => {
                console.log(chalk.bold(`\n🔧 ${step.title}\n`));
                const agent = new ToolLoopAgent({
                    model: getAgentModal(),
                    stopWhen: stepCountIs(30),
                    tools,
                });
                const result = await agent.generate({
                    prompt: stepPrompt(plan.goal, step),
                    abortSignal: interruption.signal,
                });
                return result.text;
            },
            (response) => console.log(renderTerminalMarkdown(response)),
        );
        if (interruption.signal.aborted) {
            console.log(chalk.yellow("\nPlan cancelled. Staged changes were discarded.\n"));
            return;
        }

        const approved = await runApprovalFlow(tracker);
        if (interruption.signal.aborted) {
            console.log(chalk.yellow("\nPlan cancelled. Staged changes were discarded.\n"));
            return;
        }
        if (!approved) return;

        const { errors, outputs } = executor.applyApprovedFromTracker();
        for (const output of outputs) console.log(`\n${output}\n`);
        if (errors.length) {
            console.log(chalk.red("\nSome operations reported errors:\n"));
            for (const error of errors) console.log(chalk.red(`  • ${error}`));
        } else {
            console.log(chalk.green("\n✓ Applied.\n"));
        }
    } catch (error) {
        if (!interruption.signal.aborted) throw error;
        console.log(chalk.yellow("\nPlan cancelled. Staged changes were discarded.\n"));
    } finally {
        executor.clearStaging();
        interruption.dispose();
    }
}