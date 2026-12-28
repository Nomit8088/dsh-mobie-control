import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { renderUnicodeCompact } from 'uqr';
import { DEFAULT_BOT_ACCOUNT_QUOTAS, encodePersonalInvite } from '@dsh-mobile/protocol';
import { personalInterfaces } from '@dsh-mobile/protocol/personal-network';
import { openPersonalNode } from "./personal-node.js";
import { failPersonal, parsePersonalModel } from "./personal-model.js";
import { botScope, generatePersonalTls, PersonalBotHost } from "./personal-server.js";
export function personalArgs(args) {
    if (args.length !== 3 || args[0] !== '--personal' || args[1] !== '--data-dir' || !args[2].trim()
        || args[2].startsWith('-') || args[2] !== args[2].trim())
        throw new Error('invalid arguments');
    return resolve(args[2]);
}
function amount(input, fallback) {
    if (!input)
        return fallback;
    if (!/^[1-9][0-9]*$/.test(input))
        failPersonal('protocol/args-invalid');
    return Number(input);
}
/** Collect only a reference to the secret. Never prompt for or echo the actual credential. */
export async function configureBot(node, ask, say) {
    const previous = node.ready ? node.config : undefined;
    const read = async (label, initial) => (await ask(`${label}${initial ? ` [${initial}]` : ''} `)).trim() || initial || '';
    const name = await read('助手名称', previous?.name ?? '我的助手');
    const providerId = await read('服务标识，例如 ollama', previous?.providerId);
    const baseUrl = await read('兼容服务地址，例如 http://127.0.0.1:11434/v1', previous?.baseUrl);
    const apiKeyEnv = await read('仅填凭据的环境变量名，请勿粘贴密钥。免密回环服务留空');
    const allowedModels = (await read(`可用模型，逗号分隔，格式为 ${providerId}/模型名`, previous?.allowedModels.join(',')))
        .split(',').map(id => id.trim());
    const defaultModel = await read('默认模型', allowedModels[0]);
    const quotas = previous ?? DEFAULT_BOT_ACCOUNT_QUOTAS;
    const maxDailyTurns = amount(await ask(`每日回合上限 [${quotas.maxDailyTurns}] `), quotas.maxDailyTurns);
    const maxDailyTokens = amount(await ask(`每日 token 上限 [${quotas.maxDailyTokens}] `), quotas.maxDailyTokens);
    const policy = parsePersonalModel({ name, providerId, baseUrl, allowedModels, defaultModel, maxDailyTokens, maxDailyTurns,
        ...(apiKeyEnv ? { apiKeyEnv } : {}) });
    say(`将向 ${baseUrl}/models 查询目录。默认使用 ${defaultModel}。按 UTC 日限制 ${maxDailyTurns} 回合、${maxDailyTokens} token。`);
    say('不会试发消息。实际聊天可能收费。修改配置后需在本机重新核对设备授权。');
    if (await ask('输入「确认」保存，其他输入取消 ') !== '确认')
        return false;
    await node.configure(policy, previous?.policyRev ?? 0);
    return true;
}
export function terminalCode(text, columns, rows) {
    const code = renderUnicodeCompact(text, { ecc: 'M', border: 4 });
    const lines = code.split('\n');
    if (!(columns > lines[0].length && rows >= lines.length + 2))
        throw new Error('请放大终端或缩小字号，再重新生成。');
    return `\x1b[97;40m${code}\x1b[0m`;
}
const grantHint = '1 只读本人历史，2 另允许聊天和新建话题，3 再允许选模';
async function chooseGrant(ask) {
    const value = await ask(`${grantHint} [2] `);
    if (value === '' || value === '2')
        return 'chat';
    if (value === '1')
        return 'read';
    if (value === '3')
        return 'model';
    failPersonal('protocol/args-invalid');
}
async function chooseHost(list, ask, say) {
    if (!list.length)
        failPersonal('authority/unavailable');
    list.forEach((host, index) => say(`${index + 1}  ${host}`));
    const selection = await ask('仅在可信私网上启用。输入网卡序号，重启时将核对原接口 ');
    const row = list[amount(selection, 0) - 1];
    if (!row)
        failPersonal('protocol/args-invalid');
    return row;
}
async function pair(host, ask, say, signal) {
    const grant = await chooseGrant(ask);
    const invite = await host.issue(grant);
    const { target } = host;
    const output = process.stdout;
    const active = () => !signal.aborted && target.invitationInfo()?.inviteId === invite.inviteId;
    try {
        const code = terminalCode(encodePersonalInvite(invite), output.columns, output.rows);
        // Use the alternate screen only. No URLs, data URIs, log files or QR image files.
        output.write(`\x1b[?1049h\x1b[2J\x1b[H${code}\n用 Cetus「连接我的 Bot」扫码。两分钟后过期。Ctrl+C 退出。`);
        try {
            while (active() && !target.pending())
                await delay(150, undefined, { signal });
        }
        finally {
            output.write('\x1b[2J\x1b[?1049l');
        }
        const pending = target.pending();
        if (!pending || !active())
            return say('邀请已结束。');
        const { deviceName, bindingId, shortCode } = pending;
        say(`手机「${deviceName}」  ${bindingId}  核对六位数字 ${shortCode}`);
        say(grant === 'read' ? '可读取本人的话题与历史。' : grant === 'chat' ? '可读取历史、新建话题和使用模型。' : '可读取历史、新建话题、使用及切换模型。');
        const allowed = await ask('确认手机、数字与范围相符后输入「同意」，其余输入拒绝 ') === '同意';
        if (!active())
            return say('邀请已过期或手机已离开。');
        await target.decide(invite.inviteId, bindingId, allowed ? 'allow' : 'deny', () => {
            if (signal.aborted || !output.isTTY || !process.stdin.isTTY)
                failPersonal('auth/invalid');
        });
        if (allowed && active())
            say('请在手机完成确认。');
        while (active())
            await delay(150, undefined, { signal });
        say(target.devices().some(row => row.bindingId === bindingId) ? '手机已获授权。' : '未建立绑定。');
    }
    finally {
        target.cancel(invite.inviteId);
    }
}
async function manage(node, host, ask, say) {
    const devices = host.target.devices();
    if (!devices.length)
        return say('还没有授权的手机。');
    devices.forEach((device, i) => say(`${i + 1}  ${device.deviceName}  ${device.bindingId}  ${device.scope.rules[0].actions.join(' / ')}`));
    const row = devices[amount(await ask('输入设备序号管理，直接回车返回 '), 0) - 1];
    if (!row)
        return;
    const action = await ask(`设备 ${row.bindingId}，输入「撤销」或「改权」，其他输入返回 `);
    if (action === '撤销') {
        host.target.revoke(row.bindingId, row.grantRev);
        say('已撤销。请另行核对系统 VPN 设备。');
    }
    else if (action === '改权') {
        await host.target.replace(row.bindingId, row.grantRev, botScope(node, await chooseGrant(ask)));
        say('已更新，手机需重新连接。');
    }
}
function explain(error) {
    const code = error?.code;
    switch (code) {
        case 'protocol/args-invalid': return '输入不符合要求，请核对地址、模型、额度和选择。';
        case 'storage/unavailable': return '无法打开个人目录。请核对权限、独占锁、密钥和原始数据，请勿删除后重试。';
        case 'permission/denied': return '原授权或网络发生变化，请重新核对。';
        case 'operation/conflict': return '当前状态已改变，请先关闭原监听或重新核对设备。';
        case 'turn/model-not-allowed': return '默认模型不在可用目录中，请重新配置。';
        default: return '操作未能确认，请核对本机网络、终端大小、模型服务与凭据。';
    }
}
async function consoleMain() {
    if (!process.stdin.isTTY || !process.stdout.isTTY)
        throw new Error('interactive terminal required');
    const dataDir = personalArgs(process.argv.slice(2));
    const ui = createInterface({ input: process.stdin, output: process.stdout, terminal: true, historySize: 0 });
    const stop = new AbortController();
    const { signal } = stop;
    const abort = () => stop.abort();
    process.once('SIGTERM', abort);
    ui.on('SIGINT', abort);
    ui.on('close', abort);
    const ask = text => ui.question(text, { signal });
    const say = text => { process.stdout.write(text + '\n'); };
    let node, host;
    try {
        node = await openPersonalNode({ dataDir, generateTls: generatePersonalTls });
        say('Cetus 独立个人 Bot · 仅限本机所有者。请关闭终端录制和共享。');
        while (!node.ready && !signal.aborted) {
            try {
                if (!await configureBot(node, ask, say))
                    return;
            }
            catch (error) {
                say(explain(error));
                if (signal.aborted || await ask('输入「重试」重新配置，其他输入退出 ') !== '重试')
                    return;
            }
        }
        if (signal.aborted)
            return;
        const { PersonalChat, PERSONAL_BOT_CAPS, personalBotWitness } = await import("./personal-chat.js");
        host = new PersonalBotHost(node, await PersonalChat.open(node), PERSONAL_BOT_CAPS, personalBotWitness);
        if (node.listener && !await host.restore())
            say('未能恢复原监听。请检查原网络和端口，仍可撤销设备。');
        while (!signal.aborted) {
            const net = host.network;
            const { name, defaultModel, maxDailyTurns, maxDailyTokens } = node.config;
            say(`${name} · ${defaultModel} · 每日 ${maxDailyTurns} 回合 / ${maxDailyTokens} token`);
            say(net ? `局域网 ${net.host}:${net.port}${net.vpnHost ? ` · VPN ${net.vpnHost}:${net.vpnPort}` : ''}` : '当前未监听。');
            try {
                const action = await ask('1 开启局域网  2 配对  3 手机  4 VPN  5 停用  6 配置模型  0 退出 ');
                if (action === '0')
                    return;
                if (action === '1')
                    await host.enable(await chooseHost(personalInterfaces().map(row => row.host), ask, say));
                if (action === '2')
                    await pair(host, ask, say, signal);
                if (action === '3')
                    await manage(node, host, ask, say);
                if (action === '4' && net) {
                    if (net.vpnHost) {
                        if (await ask('输入「关闭」停用 VPN 入口 ') === '关闭')
                            await host.selectVpn();
                    }
                    else
                        await host.selectVpn(await chooseHost(net.vpnAddresses, ask, say));
                }
                if (action === '5')
                    await host.disable();
                if (action === '6') {
                    if (net) {
                        say('请先停用监听，核实未决回合。');
                        continue;
                    }
                    if (await configureBot(node, ask, say)) {
                        say('配置已更新，请重启并在本机重新核对授权。');
                        return;
                    }
                }
            }
            catch (error) {
                if (!signal.aborted)
                    say(explain(error));
            }
        }
    }
    finally {
        process.off('SIGTERM', abort);
        ui.close();
        try {
            await host?.close();
        }
        finally {
            node?.close();
        }
    }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    consoleMain().catch(error => {
        if (error?.name !== 'AbortError') {
            console.error('请在本机交互终端运行 node lib/personal-cli.js --personal --data-dir <独立目录>');
            console.error(explain(error));
            process.exitCode = 1;
        }
    });
}
