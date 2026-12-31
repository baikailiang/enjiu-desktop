import { forwardRef, lazy, Suspense, type ComponentProps, type ComponentType, type ForwardedRef } from "react";
import type FullFileViewer from "@file-viewer/react-full";
import type { FileViewerHandle } from "@file-viewer/react-full";

type FileViewerProps = ComponentProps<typeof FullFileViewer>;
type LazyViewerProps = FileViewerProps & { ref?: ForwardedRef<FileViewerHandle> };

const Viewer = lazy<ComponentType<LazyViewerProps>>(async () => {
  try {
    const { default: FileViewer, setDefaultFullAssetBaseUrl } = await import("@file-viewer/react-full");
    setDefaultFullAssetBaseUrl("./file-viewer/");
    return { default: FileViewer as unknown as ComponentType<LazyViewerProps> };
  } catch (error) {
    console.error("加载文件预览器失败", error);
    return { default: () => <p role="alert">文件预览暂时不可用，请重新打开应用后重试。</p> };
  }
});

export default forwardRef<FileViewerHandle, FileViewerProps>(function FileViewer(props, ref) {
  return <Suspense fallback={<p role="status">正在加载文件预览…</p>}>
    <Viewer {...props} ref={ref} />
  </Suspense>;
});
