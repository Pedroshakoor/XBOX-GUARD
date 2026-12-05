const SENSITIVE_KEY = /(?:access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|password|passwd|credential|authorization|private[_-]?key|api[_-]?key|session[_-]?ticket|entity[_-]?token|\bbody\b|operations)/i;
const SENSITIVE_FLAG = /^(?:body(?:-file)?|data|operations|token|access-token|refresh-token|id-token|entity-token|session-ticket|secret|password|passwd|authorization|client-secret|api-key|private-key(?:-file)?|credential|certificate-file)$/i;

function redactInline(text: string): string {
  return text
    .replace(/-----BEGIN ([A-Z0-9 ]{1,64})-----[\s\S]{1,16384}?-----END \1-----/g, '[REDACTED PEM]')
    .replace(/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{1,}\.[A-Za-z0-9_-]{1,}(?![A-Za-z0-9_-])/g, '[REDACTED TOKEN]')
    .replace(/\bBearer\s+[^\s,;"']+/gi, 'Bearer [REDACTED]')
    .replace(/((?:"?)(?:access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|password|passwd|credential|authorization|private[_-]?key|api[_-]?key|session[_-]?ticket|entity[_-]?token)(?:"?)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;)}]+)/gi, '$1"[REDACTED]"')
    .replace(/(--(?:body|body-file|data|operations|token|access-token|refresh-token|id-token|entity-token|session-ticket|secret|password|passwd|authorization|client-secret|api-key|private-key(?:-file)?|credential|certificate-file))(=|\s+)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1$2[REDACTED]');
}

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactValue);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, SENSITIVE_KEY.test(key) ? '[REDACTED]' : redactValue(item)]));
  }
  return typeof value === 'string' ? redactInline(value) : value;
}

export function redactText(text: string): string {
  const trimmed = text.trim();
  if (trimmed) {
    try {
      const original = JSON.parse(trimmed) as unknown;
      const redacted = redactValue(original);
      if (JSON.stringify(original) !== JSON.stringify(redacted)) return JSON.stringify(redacted);
    } catch {
      // Non-JSON CLI output still gets the same inline secret scrubbing.
    }
  }
  return redactInline(text);
}

export function redactArgs(args: string[]): string[] {
  const redacted: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const separator = arg.indexOf('=');
    const flag = separator < 0 ? arg : arg.slice(0, separator);
    if (flag.startsWith('-') && SENSITIVE_FLAG.test(flag.replace(/^-+/, ''))) {
      if (separator >= 0) redacted.push(`${flag}=[REDACTED]`);
      else {
        redacted.push(arg);
        if (i + 1 < args.length) {
          redacted.push('[REDACTED]');
          i++;
        }
      }
    } else {
      redacted.push(redactText(arg));
    }
  }
  return redacted;
}
