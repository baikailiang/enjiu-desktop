type Request = <T>(path: string, init?: RequestInit) => Promise<T>;
type Binary = (path: string) => Promise<{ bytes: Buffer | Uint8Array; type: string }>;

export interface OrgLibraryRaw {
  id: number;
  name: string;
  unit_type: string;
  path: string;
  material_count: number;
  updated_at: string;
}

export interface OrgLibraryMaterialRaw {
  id: number;
  org_unit_id: number;
  name: string;
  version: number;
  size_bytes: number;
  content_type: string;
  updated_at: string;
}

export interface OrgLibraryMaterialsRaw {
  org: {
    id: number;
    name: string;
    unit_type: string;
    path: string;
    material_count: number;
  };
  materials: OrgLibraryMaterialRaw[];
}

export function createLibraryOrgService(options: { request: Request; binary: Binary }) {
  const base = "/library/org-libraries";
  return {
    async list() {
      const data = await options.request<{ items: OrgLibraryRaw[] }>(base);
      return data.items;
    },
    materials(orgId: number, query = "") {
      const search = new URLSearchParams();
      if (query.trim()) search.set("q", query.trim().slice(0, 100));
      const suffix = search.size ? "?" + search.toString() : "";
      return options.request<OrgLibraryMaterialsRaw>(base + "/" + orgId + "/materials" + suffix);
    },
    download(orgId: number, materialId: number) {
      return options.binary(base + "/" + orgId + "/materials/" + materialId + "/download");
    },
  };
}

export type LibraryOrgService = ReturnType<typeof createLibraryOrgService>;
