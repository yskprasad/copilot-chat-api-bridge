/** Minimal stub so pure logic can be tested outside the VS Code host. */
export class LanguageModelChatMessage {
    static User(prompt: string): { role: number; content: unknown[] } {
        return { role: 2, content: [{ type: 'text', value: prompt }] };
    }
    static Assistant(prompt: string): { role: number; content: unknown[] } {
        return { role: 3, content: [{ type: 'text', value: prompt }] };
    }
}
export const lm = {};