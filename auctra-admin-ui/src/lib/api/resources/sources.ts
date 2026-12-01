import { apiRequestAuthed } from "@/lib/api/authenticated-request";

export type SourceOption = {
  id: string;
  code: string;
  name: string;
};

/** Lists sources for operators: GET /api/v1/sources/readable. */
export async function listReadableSources(): Promise<SourceOption[]> {
  const data = await apiRequestAuthed<{ items: SourceOption[] }>(
    "/api/v1/sources/readable",
  );
  return data.items;
}

/** Lists catalogue sources from GET /api/v1/sources (source:manage). */
export async function listSources(): Promise<SourceOption[]> {
  const data = await apiRequestAuthed<{ items: SourceOption[] }>(
    "/api/v1/sources",
  );
  return data.items;
}
