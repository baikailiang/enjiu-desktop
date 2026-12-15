function namedChildren(text: string) {
  const names: string[] = [];
  let rest = text.trimStart();
  while (rest) {
    const match = /^(?:`([^`]+)`|"([^"]+)"|'([^']+)'|“([^”]+)”|「([^」]+)」|([^\\/`"'“”「」\s，。；、,]+?\.[a-z\d]{1,10})(?=$|[\s、，。；,]|和|及|与|的))/i.exec(rest);
    const name = match?.slice(1).find(Boolean);
    if (!match || !name || /[\\/:]/.test(name) || !/\.[a-z\d]{1,10}$/i.test(name)) break;
    names.push(name);
    const separator = /^\s*(?:、|，|,|和|以及|及|与)\s*|^\s+/.exec(rest.slice(match[0].length));
    if (!separator) break;
    rest = rest.slice(match[0].length + separator[0].length);
  }
  return names;
}

// Read candidates from the user's message. Only the main process can resolve or authorize them.
export function localPathInputs(message: string, windows: boolean): string[] {
  const absolute = windows ? /^[a-z]:[\\/]/i : /^\/(?!\/)/;
  const starts = windows
    ? /`[^`\r\n]+`|"[^"\r\n]+"|'[^'\r\n]+'|“[^”\r\n]+”|「[^」\r\n]+」|[a-z]:[\\/][^\s，。；、！？：:,;!?"'`“”「」<>|]*/gi
    : /`[^`\r\n]+`|"[^"\r\n]+"|'[^'\r\n]+'|“[^”\r\n]+”|「[^」\r\n]+」|(?<![\w:/])\/(?!\/)[^\s，。；、！？：:,;!?"'`“”「」<>|]*/g;
  const unquote = (value: string) => /^[`"'“「]/.test(value) ? value.slice(1, -1).trim() : value;
  const matches = [...message.matchAll(starts)].filter(match => absolute.test(unquote(match[0])));
  const results = new Set<string>();
  for (const [index, match] of matches.entries()) {
    const raw = match[0];
    const at = match.index;
    const quoted = /^[`"'“「]/.test(raw);
    const value = unquote(raw);
    if (/^(?:https?|file):[^\s]*$/i.test(message.slice(0, at).split(/\s+/).at(-1) ?? "")) continue;
    const prefix = message.slice(0, at).split(/[\r\n，。；,;]/).at(-1) ?? "";
    if (/(?:保存|输出|导出|写入|写到|生成到|存到|放到|删除|移动|改名|重命名|执行)(?:至|到|在|为)?(?:以下|下列|这个|指定的)?(?:文件夹|目录|路径)?(?:为)?\s*[:：]?[（(\s]*$|(?:不要|禁止|无需|不用)(?:读取|查看|打开|使用)\s*$/.test(prefix)) continue;

    const nextAt = matches[index + 1]?.index ?? message.length;
    const suffix = message.slice(at + raw.length, nextAt);
    const bare = quoted ? value : value.slice(0, nextAt - at);
    const locator = /(?:目录下的?|文件夹下的?|目录内的?|文件夹内的?|下的|中的|里面的)/;
    const followedByNames = /^\s*(?:目录下的?|文件夹下的?|目录内的?|文件夹内的?|下的|中的|里面的|下(?=\s*[`"'“「]))/.exec(suffix);
    const embeddedNames = !quoted && locator.exec(bare);
    const directoryPart = embeddedNames || followedByNames;
    if (directoryPart) {
      const folder = (embeddedNames ? bare.slice(0, directoryPart.index) : value).trim();
      const remainder = (embeddedNames ? bare + suffix : suffix).slice(directoryPart.index + directoryPart[0].length);
      const names = namedChildren(remainder);
      if (names.length) {
        for (const name of names) results.add(folder.replace(/[\\/]+$/, "") + (windows ? "\\" : "/") + name);
        continue;
      }
      if (!quoted) {
        results.add(folder);
        continue;
      }
    }
    if (quoted) {
      results.add(value);
      continue;
    }
    // Stop a bare path at prose boundaries. Quoting remains available for ambiguous names.
    const end = /\.(?:xlsx|docx|pdf|csv|txt|md)(?=$|\s|和|及|的|并|[）)])/i.exec(bare);
    if (end) results.add(bare.slice(0, end.index + end[0].length));
    else {
      const fileTail = /^\s+[^，。；、,;`"“”「」<>|:\r\n]+?\.(?:xlsx|docx|pdf|csv|txt|md)(?=$|\s|和|及|的|并|[，。；）)])/i.exec(suffix);
      if (fileTail && !/[，。；、]|(?:请|将|并|和|及|使用|生成|输出|保存)\s/.test(fileTail[0].trimStart())) results.add(bare + fileTail[0]);
      else results.add(bare.split(/(?:\s+|并(?:读取|列出|统计|核对|生成|汇总)|里的)/)[0].replace(/[）)]+$/, ""));
    }
  }
  return [...results].filter(Boolean);
}
