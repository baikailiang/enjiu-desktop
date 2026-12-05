import { memo } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

function replyUrl(value: string) {
  try {
    const url = new URL(value);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password)
      return url.href;
  } catch {
    return "";
  }
  return "";
}

export const ReplyMarkdown = memo(function ReplyMarkdown({
  text, openLink,
}: { text: string; openLink: (url: string) => void }) {
  return <div className="task-prose">
    <Markdown
      skipHtml
      remarkPlugins={[remarkGfm]}
      urlTransform={replyUrl}
      components={{
        a: ({ href, children }) => href
          ? <a href={href} onClick={(event) => { event.preventDefault(); openLink(href); }}>{children}</a>
          : <span>{children}</span>,
        img: ({ alt }) => alt ? <span>{alt}</span> : null,
        table: ({ children }) => <div className="task-table-scroll" tabIndex={0}><table>{children}</table></div>,
      }}
    >{text}</Markdown>
  </div>;
});
