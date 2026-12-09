import { memo, type ReactNode } from "react";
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
  text, openLink, artifactLink,
}: { text: string; openLink: (url: string) => void; artifactLink?: (reference: string) => (() => void) | undefined }) {
  const artifactButton = (label: ReactNode, open: () => void) =>
    <button type="button" className="reply-artifact-link" onClick={open}>{label}</button>;
  return <div className="task-prose">
    <Markdown
      skipHtml
      remarkPlugins={[remarkGfm]}
      urlTransform={url => artifactLink?.(url) ? url : replyUrl(url)}
      components={{
        a: ({ href, children, node }) => {
          const open = href && artifactLink?.(href);
          const label = node?.children.map(child => child.type === "text" ? child.value
            : child.type === "element" ? child.children.map(part => part.type === "text" ? part.value : "").join("") : "").join("");
          if (open) return artifactButton(label || "预览文件", open);
          return href
            ? <a href={href} onClick={(event) => { event.preventDefault(); openLink(href); }}>{children}</a>
            : <span>{children}</span>;
        },
        code: ({ children, className }) => {
          const reference = typeof children === "string" && children.trim();
          const open = !className && reference && artifactLink?.(reference);
          return open ? artifactButton(children, open) : <code className={className}>{children}</code>;
        },
        img: ({ alt }) => alt ? <span>{alt}</span> : null,
        table: ({ children }) => <div className="task-table-scroll" tabIndex={0}><table>{children}</table></div>,
      }}
    >{text}</Markdown>
  </div>;
});
