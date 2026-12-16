export async function executeSelectedSteps<TStep>(
    steps: readonly TStep[],
    execute: (step: TStep) => Promise<string | undefined>,
    onText: (text: string) => void,
): Promise<void> {
    for (const step of steps) {
        const text = await execute(step);
        if (text?.trim()) onText(text);
    }
}
