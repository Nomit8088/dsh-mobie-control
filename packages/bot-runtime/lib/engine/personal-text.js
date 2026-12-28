import { join } from 'node:path';
import { Agent } from '@mastra/core/agent';
import { noopLogger } from '@mastra/core/logger';
import { StreamErrorRetryProcessor } from '@mastra/core/processors';
import { LibSQLStore } from '@mastra/libsql';
import { botResourceId, MAX_INBOUND_FRAME_BYTES } from '@dsh-mobile/protocol';
import { digest } from "../personal-ledger.js";
import { failPersonal as deny } from "../personal-model.js";
import { estimateTurnTokens } from "./turn-usage.js";
const instructions = '请根据当前话题用文字回答。你没有可用工具，不能执行外部操作。';
export const inputCost = (prompt) => estimateTurnTokens(JSON.stringify(prompt), instructions);
// An incompatible upstream can echo a request header as ordinary streamed text. Delay just
// the suffix that might still become the configured credential across two or more chunks.
function guardOutput(key) {
    let held = '';
    return (text, final = false) => {
        if (!key)
            return text;
        const data = held + text;
        if (data.includes(key))
            deny('authority/unavailable');
        held = '';
        if (!final) {
            for (let i = Math.max(0, data.length - key.length + 1); i < data.length; i++) {
                if (data[i] === key[0] && key.startsWith(data.slice(i))) {
                    held = data.slice(i);
                    break;
                }
            }
        }
        return data.slice(0, data.length - held.length);
    };
}
// No model router, environment fallback, file fetcher or second attempt. Only this call site
// receives the credential. Never pass an upstream error, headers or response body to Mastra logs.
export async function streamPersonalText({ node, turn, prompt, signal, check, dispatch, delta }) {
    const modelId = turn.model.slice(turn.model.indexOf('/') + 1);
    let attempted = false, finished = false;
    let usage;
    const outcome = { status: 'unknown' };
    let text = '';
    const model = {
        specificationVersion: 'v2', provider: node.config.providerId, modelId, supportedUrls: {},
        async doGenerate() { return deny('capability/unavailable'); },
        async doStream(options) {
            check();
            if (attempted || options.tools?.length)
                deny('capability/unavailable');
            attempted = true;
            const messages = options.prompt.map(({ role, content }) => {
                if (role === 'tool')
                    deny('capability/unavailable');
                return { role, content: typeof content === 'string' ? content : content.map(part => part.type === 'text' ? part.text : deny('capability/unavailable')).join('') };
            });
            const target = await node.resolveModel(turn.model, turn.policyRev);
            const config = node.config;
            if (target.id !== turn.model || target.url !== config.baseUrl || target.api !== 'chat')
                deny('turn/model-not-allowed');
            const body = JSON.stringify({ model: modelId, messages, stream: true, stream_options: { include_usage: true },
                max_tokens: turn.maxOutputTokens });
            check();
            dispatch();
            const response = await fetch(`${target.url}/chat/completions`, { method: 'POST', redirect: 'error', signal,
                headers: { 'content-type': 'application/json', accept: 'text/event-stream',
                    ...(config.apiKeyEnv ? { authorization: `Bearer ${target.apiKey}` } : {}) }, body,
            }).catch(() => deny('authority/unavailable'));
            if (!response.ok || response.redirected || !response.body || !/^text\/event-stream(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
                if (!response.ok)
                    outcome.status = 'failed';
                await response.body?.cancel();
                deny('authority/unavailable');
            }
            // Chat Completions emits one JSON object per SSE data line. A partial stream is never a receipt.
            let bytes = 0, outputBytes = 0, pending = '', reason;
            const safe = guardOutput(config.apiKeyEnv ? target.apiKey : undefined);
            const decoder = new TextDecoder('utf-8', { fatal: true });
            const stream = response.body.pipeThrough(new TransformStream({
                start(controller) { controller.enqueue({ type: 'text-start', id: turn.turnId }); },
                transform(chunk, controller) {
                    check();
                    bytes += chunk.byteLength;
                    if (bytes > 4 * 1024 * 1024)
                        deny('quota/exceeded');
                    pending += decoder.decode(chunk, { stream: true });
                    const lines = pending.split('\n');
                    pending = lines.pop();
                    if (pending.length > MAX_INBOUND_FRAME_BYTES)
                        deny('quota/exceeded');
                    for (const line of lines) {
                        if (!line.startsWith('data:'))
                            continue;
                        const data = line.slice(5).trim();
                        if (data === '[DONE]') {
                            if (!reason)
                                deny('authority/unavailable');
                            const tail = safe('', true);
                            if (tail)
                                controller.enqueue({ type: 'text-delta', id: turn.turnId, delta: tail });
                            finished = true;
                            outcome.status = reason === 'stop' && outputBytes > 0 ? 'completed' : 'incomplete';
                            controller.enqueue({ type: 'text-end', id: turn.turnId });
                            controller.enqueue({ type: 'finish', finishReason: reason, usage: usage ??
                                    { inputTokens: undefined, outputTokens: undefined, totalTokens: undefined } });
                            controller.terminate();
                            return;
                        }
                        let event;
                        try {
                            event = JSON.parse(data);
                        }
                        catch {
                            deny('authority/unavailable');
                        }
                        if (event?.error || !Array.isArray(event?.choices) || event.choices.length > 1)
                            deny('authority/unavailable');
                        if (event.usage) {
                            const { prompt_tokens: inputTokens, completion_tokens: outputTokens, total_tokens: totalTokens } = event.usage;
                            if ([inputTokens, outputTokens, totalTokens].every(n => Number.isSafeInteger(n) && n > 0 && n <= 2 ** 31)
                                && totalTokens >= inputTokens + outputTokens)
                                usage = { inputTokens, outputTokens, totalTokens };
                        }
                        const choice = event.choices[0];
                        if (!choice && event.usage)
                            continue;
                        if (!choice || reason || (choice.index ?? 0) !== 0 || choice.delta?.tool_calls || choice.delta?.function_call) {
                            outcome.status = 'failed';
                            deny('capability/unavailable');
                        }
                        const part = choice.delta?.content ?? '';
                        if (typeof part !== 'string' || /\p{Cs}/u.test(part))
                            deny('authority/unavailable');
                        if (part) {
                            outputBytes += Buffer.byteLength(JSON.stringify(part)) - 2;
                            if (outputBytes > MAX_INBOUND_FRAME_BYTES - 4096)
                                deny('quota/exceeded');
                            const delta = safe(part);
                            if (delta)
                                controller.enqueue({ type: 'text-delta', id: turn.turnId, delta });
                        }
                        if (choice.finish_reason != null) {
                            if (!['stop', 'length'].includes(choice.finish_reason)) {
                                outcome.status = 'failed';
                                deny('authority/unavailable');
                            }
                            reason = choice.finish_reason;
                        }
                    }
                },
                flush() { if (!finished)
                    deny('authority/unavailable'); },
            }));
            return { stream };
        },
    };
    const agent = new Agent({ id: node.botId, name: node.config.name, instructions, model, maxRetries: 0,
        errorProcessors: [new StreamErrorRetryProcessor({ maxRetries: 0 })] });
    agent.__setLogger(noopLogger);
    try {
        const output = await agent.stream(prompt, { maxSteps: 1, maxProcessorRetries: 0, disableBackgroundTasks: true,
            abortSignal: signal, modelSettings: { maxOutputTokens: turn.maxOutputTokens } });
        for await (const chunk of output.fullStream) {
            check();
            if (chunk.type === 'error' || chunk.type === 'tool-call')
                deny('authority/unavailable');
            if (chunk.type === 'text-delta' && chunk.payload.text) {
                text += chunk.payload.text;
                delta(chunk.payload.text);
            }
        }
    }
    catch {
        if (outcome.status !== 'failed')
            outcome.status = text ? 'incomplete' : 'unknown';
    }
    if (!finished && text)
        outcome.status = 'incomplete';
    return { status: outcome.status, text, usage };
}
/** Initialize only Mastra's message store. The Agent has no Memory instance or background workers. */
export async function openPersonalHistory(node) {
    const resourceId = botResourceId(node.botId, node.ownerId);
    const path = join(node.dataDir, 'mastra.sqlite');
    const storage = new LibSQLStore({ id: `personal-${node.nodeId}`, disableInit: true,
        url: `file:${path.replaceAll('%', '%25').replaceAll('#', '%23').replaceAll('?', '%3F')}` });
    try {
        storage.__setLogger(noopLogger);
        const memory = await storage.getStore('memory');
        if (!memory)
            deny('storage/unavailable');
        await memory.init();
        return {
            close: () => storage.close(),
            async read(threadId, refs) {
                if (!refs.length)
                    return [];
                const { messages } = await memory.listMessagesById({ messageIds: refs.map(ref => ref.messageId) });
                const byId = new Map(messages.map(message => [message.id, message]));
                return refs.map(({ messageId, turnId, role, digest: hash, createdAt }) => {
                    const row = byId.get(messageId);
                    const part = row?.content.parts?.[0];
                    if (!row || row.threadId !== threadId || row.resourceId !== resourceId || row.role !== role || row.content.parts?.length !== 1
                        || part?.type !== 'text' || typeof part.text !== 'string' || digest(part.text) !== hash || row.createdAt.getTime() !== createdAt
                        || messageId !== `${role}:${turnId}`)
                        deny('storage/unavailable');
                    return { messageId, turnId, role, text: part.text, createdAt };
                });
            },
            async save(turn, input, text, started, check) {
                const { threadId, turnId } = turn;
                const thread = await memory.getThreadById({ threadId });
                check();
                if (thread && thread.resourceId !== resourceId)
                    deny('permission/denied');
                if (!thread)
                    await memory.saveThread({ thread: { id: threadId, resourceId, title: threadId,
                            createdAt: new Date(started), updatedAt: new Date(started) } });
                check();
                const item = (role, text, createdAt) => ({ role, messageId: `${role}:${turnId}`, turnId, text, createdAt });
                const pair = [item('user', input, started), item('assistant', text, Math.max(started + 1, Date.now()))];
                await memory.saveMessages({ messages: pair.map(m => ({ id: m.messageId, threadId, resourceId,
                        role: m.role, createdAt: new Date(m.createdAt), content: { format: 2, parts: [{ type: 'text', text: m.text }] } })) });
                return [...pair];
            },
        };
    }
    catch (cause) {
        await storage.close();
        throw cause;
    }
}
