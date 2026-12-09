import { useEffect, useRef, useState } from "react";
import FileViewer, { setDefaultFullAssetBaseUrl } from "@file-viewer/react-full";
import { friendlyError } from "./feedback";

setDefaultFullAssetBaseUrl("./file-viewer/");

/** 旧产物文件名带 uuid 后缀（如「Word 报告-02ce7280-….docx」），展示时去掉，保留扩展名。 */
function cleanArtifactName(name: string) {
  return name.replace(
    /-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[^.]+)?$/i,
    "$1",
  );
}

/**
 * 右侧文档预览：从资料库按 artifact 引用读取字节，复用资料库同一套 FileViewer 渲染。
 * 仅做展示，不修改文件内容；左侧边界可拖动调整宽度（通过 onResize 改上层栅格列宽）。
 */
export function ArtifactPreview({ id, title, dark, width, onResize, close }: {
  id: string;
  title: string;
  dark: boolean;
  width?: number;
  onResize: (width: number) => void;
  close: () => void;
}) {
  const [buffer, setBuffer] = useState<ArrayBuffer>();
  const [name, setName] = useState(title);
  const [error, setError] = useState("");
  const aside = useRef<HTMLElement>(null);

  useEffect(() => {
    let disposed = false;
    setBuffer(undefined);
    setError("");
    setName(cleanArtifactName(title));
    const apply = (bytes: Uint8Array, nextName?: string) => {
      if (disposed) return;
      const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      setBuffer(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer);
      if (nextName) setName(cleanArtifactName(nextName));
    };
    // 优先直接用库内内容渲染（文件被移动/删除也能看）；失败再回退到资料库文件
    void (window.desk.artifactBytes
      ? window.desk.artifactBytes(id).then(result => apply(result.buffer, result.name))
      : Promise.reject(new Error("fallback"))
    ).catch(() => window.desk.library.bytes("library:artifact:" + id)
      .then(result => apply(result.buffer, result.name))
    ).catch(reason => {
      if (!disposed) setError(friendlyError(reason, "无法读取该文档"));
    });
    return () => { disposed = true; };
  }, [id, title]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  // 向左拖动左侧边界可以放大预览区，查看完整内容
  function beginResize(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width ?? aside.current?.getBoundingClientRect().width ?? 480;
    const move = (e: PointerEvent) => {
      const next = startWidth + (startX - e.clientX);
      onResize(Math.min(window.innerWidth - 280, Math.max(300, Math.round(next))));
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      document.body.classList.remove("resizing-artifact-preview");
    };
    document.body.classList.add("resizing-artifact-preview");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  return (
    <aside ref={aside} className="artifact-preview" aria-label={"预览 " + title}>
      <div
        className="artifact-preview-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整预览宽度"
        title="拖动调整宽度"
        onPointerDown={beginResize}
      />
      <header>
        <strong title={name}>{name}</strong>
        <button type="button" aria-label="关闭预览" onClick={close}>×</button>
      </header>
      <div className="artifact-preview-body">
        {error ? (
          <p role="alert" className="artifact-preview-note">{error}</p>
        ) : buffer ? (
          <FileViewer
            buffer={buffer}
            filename={name}
            options={{ theme: dark ? "dark" : "light", locale: "zh-CN", toolbar: false }}
            style={{ width: "100%", height: "100%" }}
          />
        ) : (
          <p role="status" className="artifact-preview-note">正在打开…</p>
        )}
      </div>
    </aside>
  );
}
