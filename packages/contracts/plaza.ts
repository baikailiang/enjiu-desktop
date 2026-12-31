export type PlazaMode = "all" | "course" | "experience" | "following" | "favorites" | "mine";
export type PlazaType = "course" | "experience";
export const plazaCategories = ["人才培养", "教学设计", "教研协作", "质量管理"] as const;
export type PlazaCategory = (typeof plazaCategories)[number];
export type PlazaSort = "latest" | "quotes" | "views";

export interface PlazaItem {
  id: number;
  title: string;
  description: string;
  type: PlazaType | "general";
  course: string;
  about: string;
  authorId: number | null;
  author: string;
  tags: string[];
  mine: boolean;
  following: boolean;
  favorited: boolean;
  followers: number;
  favorites: number;
  views: number;
  quotes: number;
  documents: number;
  featured: boolean;
  updatedAt?: string | null;
  version?: string | null;
  organization?: string | null;
  referenceable?: boolean;
  category?: string | null;
}

export interface PlazaFile {
  id: string;
  name: string;
  folderId?: number | null;
  status: string;
  size: number;
}

export interface PlazaFolder {
  id: number;
  parentId?: number | null;
  name: string;
}

export interface PlazaPreview {
  text: string;
  truncated: boolean;
  media: string | null;
}

export interface PlazaPublication {
  type: PlazaType;
  course: string;
  summary: string;
  about: string;
  tags: string[];
}

export interface PlazaReference {
  kbId: number;
  title: string;
  name: string;
  version: string;
  ref: string;
}

export type PlazaSource = Omit<PlazaReference, "ref"> & { id: string };

export interface PlazaApi {
  list(mode: PlazaMode, q: string, page: number, authorId?: number, category?: string, sort?: PlazaSort): Promise<{ items: PlazaItem[]; total: number; featured: PlazaItem[] }>;
  detail(id: number): Promise<PlazaItem>;
  files(id: number, page: number): Promise<{ files: PlazaFile[]; folders: PlazaFolder[]; more: boolean }>;
  preview(id: number, file: string): Promise<PlazaPreview>;
  media(id: number, file: string): Promise<{ bytes: Uint8Array; type: string }>;
  source(id: number, file: string): Promise<{ bytes: Uint8Array; type: string }>;
  download(id: number, file: string, filename: string): Promise<boolean>;
  follow(author: number, following: boolean): Promise<void>;
  favorite(id: number): Promise<void>;
  candidates(q: string, page: number): Promise<{ items: { id: number; title: string; description: string; eligible: boolean }[]; more: boolean }>;
  publish(id: number, publication: PlazaPublication): Promise<void>;
  unpublish(id: number): Promise<void>;
  upload(id: number): Promise<boolean>;
  replace(id: number, prior: string, fresh: string): Promise<void>;
  reference(id: number, file?: string): Promise<PlazaReference>;
  copyLink(id: number): Promise<void>;
}