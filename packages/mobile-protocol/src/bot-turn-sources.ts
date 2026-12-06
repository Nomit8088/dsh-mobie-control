import { isPublicPlatformOrigin, platformExact } from './platform.ts';

export const BOT_CAP_TURN_SOURCES = 'bot/v1/turn-sources';
export const BOT_TURN_SOURCE_LIMIT = 8;
export const BOT_TURN_SOURCE_LABEL_LIMIT = 160;
export const BOT_TURN_SOURCE_URL_LIMIT = 1024;

export interface BotTurnSource {
  readonly kind: 'web' | 'attachment' | 'github' | 'google' | 'feishu' | 'wecom' | 'mail' | 'mcp';
  readonly label: string;
  readonly url?: string;
}

export type BotConnectorHint = 'github' | 'google' | 'feishu' | 'wecom' | 'mail';

const SOURCE_LABEL = (value: unknown): boolean => typeof value === 'string' && value.length > 0
  && value.length <= BOT_TURN_SOURCE_LABEL_LIMIT && value.trim() === value && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
const SOURCE_KIND = (value: unknown): boolean =>
  value === 'web' || value === 'attachment' || value === 'mcp' || isConnectorHint(value);
const GITHUB_RESULT = /^https:\/\/github\.com\/(?!apps\/|login(?:\/|$)|settings(?:\/|$)|sessions(?:\/|$)|oauth(?:\/|$))[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/(?:issues|pull|commit|commits|releases|actions|blob|tree|discussions)(?:\/[A-Za-z0-9_.-]+)*)?$/u;
const GOOGLE_GMAIL_RESULT = /^https:\/\/mail\.google\.com\/mail\/u\/0\/#all\/[A-Za-z0-9_-]{1,512}$/u;
const GOOGLE_CALENDAR_RESULT = /^https:\/\/(www|calendar)\.google\.com\/calendar\/event\?eid=(?:[A-Za-z0-9_-]|%3D)+$/u;
const GOOGLE_DRIVE_RESULT = /^https:\/\/drive\.google\.com\/open\?id=[A-Za-z0-9_-]{1,512}$/u;
const FEISHU_RESULT = /^https:\/\/([a-z0-9.-]+\.)?(feishu\.cn|larksuite\.com)(\/[A-Za-z0-9._~!$&'()*+,;=:@/%-]*)?$/u;
const WECOM_RESULT = /^https:\/\/([a-z0-9.-]+\.)?(weixin\.qq\.com|qq\.com)(\/[A-Za-z0-9._~!$&'()*+,;=:@/%-]*)?$/u;
const WEB_LINK = /^https?:\/\/([a-z0-9.-]+)(\/[A-Za-z0-9._~!$&'()*+,;=:@/%-]*)$/u;
const AUTHORIZATION_PATH = /(?:^|\/)(?:oauth[0-9]*|authorize|authorization|sign[\-_]?in|login|saml|sso)(?:[/.;]|$)/iu;

function isConnectorHint(value: unknown): value is BotConnectorHint {
  return value === 'github' || value === 'google' || value === 'feishu' || value === 'wecom' || value === 'mail';
}

function isWebLink(value: string): boolean {
  // Check the serialized form as well. React Native's URL implementation does not canonicalize paths.
  const match = WEB_LINK.exec(value);
  if (!match) return false;
  const host = match[1]!;
  if (!isPublicPlatformOrigin(`https://${host}`) || host === 'accounts.google.com'
    || /\.(?:localhost|local|internal|lan|home|arpa|onion|localdomain|corp|intranet|private)$/u.test(host)) return false;
  const path = match[2]!;
  try {
    const decoded = decodeURIComponent(path);
    return !/[\\\p{Cc}\p{Cf}\p{Cs}]/u.test(decoded)
      && !decoded.split('/').some(segment => segment === '.' || segment === '..')
      && !AUTHORIZATION_PATH.test(decoded)
      && !(host === 'github.com' && /^\/apps\/[^/]+\/installations\/new\/?$/iu.test(decoded))
      && new URL(value).href === value;
  } catch {
    return false;
  }
}

function isSourceUrl(kind: unknown, value: unknown): boolean {
  if (typeof value !== 'string' || value.length > BOT_TURN_SOURCE_URL_LIMIT || /\s/u.test(value)) return false;
  switch (kind) {
    case 'web':
    case 'mcp':
      return isWebLink(value);
    case 'github':
      return GITHUB_RESULT.test(value) && !/\/(?:\.|\.\.)(?:\/|$)/u.test(value);
    case 'google':
      return GOOGLE_GMAIL_RESULT.test(value) || GOOGLE_CALENDAR_RESULT.test(value) || GOOGLE_DRIVE_RESULT.test(value);
    case 'feishu':
      return FEISHU_RESULT.test(value);
    case 'wecom':
      return WECOM_RESULT.test(value);
    case 'mail':
      return value === 'https://mail.qq.com/';
    default:
      return false;
  }
}

function isSource(value: unknown): value is BotTurnSource {
  const fields = { kind: SOURCE_KIND, label: SOURCE_LABEL };
  if (platformExact(value, fields)) return true;
  const kind = value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, 'kind')?.value : undefined;
  return platformExact(value, { ...fields, url: url => isSourceUrl(kind, url) });
}

export function isBotTurnSources(value: unknown): value is readonly BotTurnSource[] {
  if (!Array.isArray(value) || value.length > BOT_TURN_SOURCE_LIMIT) return false;
  for (let index = 0; index < value.length; index++) {
    if (!isSource(Object.getOwnPropertyDescriptor(value, index)?.value)) return false;
  }
  return true;
}

export function isBotConnectorHints(value: unknown): value is readonly BotConnectorHint[] {
  if (!Array.isArray(value) || value.length > 5) return false;
  const seen = new Set<BotConnectorHint>();
  for (let index = 0; index < value.length; index++) {
    const hint: unknown = Object.getOwnPropertyDescriptor(value, index)?.value;
    if (!isConnectorHint(hint) || seen.has(hint)) return false;
    seen.add(hint);
  }
  return true;
}
