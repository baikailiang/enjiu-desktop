declare module "tar" {
  export interface TarEntry {
    type: string;
    path: string;
    size?: number;
  }
  export interface ExtractOptions {
    file: string;
    cwd: string;
    strict?: boolean;
    preservePaths?: boolean;
    filter?: (path: string, entry: TarEntry) => boolean;
  }
  export function x(options: ExtractOptions): Promise<void>;
  export function c(
    options: { gzip?: boolean; cwd?: string; file?: string; portable?: boolean },
    files: string[],
  ): Promise<void>;
}