/**
 * Lightweight CLI argument parser supporting both normal argv arrays
 * and single raw argument strings (as passed by slash commands).
 */

export function splitRawArgumentString(raw) {
  const tokens = [];
  let current = "";
  let quote = null;
  let escaping = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];

    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }

    if (ch === "\\" && quote !== "'") {
      escaping = true;
      continue;
    }

    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }

    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }

    current += ch;
  }

  if (escaping) {
    current += "\\";
  }

  if (quote) {
    throw new Error(`Unterminated ${quote} quote in arguments.`);
  }

  if (current.length > 0) {
    tokens.push(current);
  }

  return tokens;
}

export function normalizeArgv(argv) {
  if (argv.length === 1) {
    const [raw] = argv;
    if (!raw || !raw.trim()) {
      return [];
    }
    if (/\s/.test(raw.trim())) {
      return splitRawArgumentString(raw);
    }
  }
  return argv;
}

export function parseArgs(argv, config = {}) {
  const valueFlags = new Set(config.valueFlags ?? []);
  const booleanFlags = new Set(config.booleanFlags ?? []);
  const aliasMap = config.aliasMap ?? {};

  const options = {};
  const positionals = [];
  let passthrough = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];

    if (passthrough) {
      positionals.push(token);
      continue;
    }

    if (token === "--") {
      passthrough = true;
      continue;
    }

    if (token.startsWith("--") && token.length > 2) {
      const eqIndex = token.indexOf("=");
      const rawName = eqIndex >= 0 ? token.slice(2, eqIndex) : token.slice(2);
      const inlineValue = eqIndex >= 0 ? token.slice(eqIndex + 1) : null;
      const name = aliasMap[rawName] ?? rawName;

      if (valueFlags.has(name)) {
        if (inlineValue !== null) {
          options[name] = inlineValue;
        } else {
          if (i + 1 >= argv.length) {
            throw new Error(`Missing value for --${rawName}.`);
          }
          options[name] = argv[++i];
        }
        continue;
      }

      if (booleanFlags.has(name)) {
        if (inlineValue !== null) {
          options[name] = inlineValue !== "false" && inlineValue !== "0";
        } else {
          options[name] = true;
        }
        continue;
      }

      throw new Error(`Unknown option: --${rawName}`);
    }

    if (token.startsWith("-") && token.length === 2) {
      const shortKey = token.slice(1);
      const name = aliasMap[shortKey];
      if (!name) {
        throw new Error(`Unknown option: ${token}`);
      }
      if (valueFlags.has(name)) {
        if (i + 1 >= argv.length) {
          throw new Error(`Missing value for ${token}.`);
        }
        options[name] = argv[++i];
        continue;
      }
      if (booleanFlags.has(name)) {
        options[name] = true;
        continue;
      }
    }

    positionals.push(token);
  }

  return { options, positionals };
}
