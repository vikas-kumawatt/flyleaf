// Book detail draws the cover and title it was opened with while the rest
// loads (PRD §6.24 "Cover and title from the navigation payload render
// immediately"; LA-04 F5). The payload travels as route params: catalog data
// only, never anything about the reader.

export interface WorkPreview {
  title: string;
  coverId: number | null;
  author: string | null;
}

type PreviewSource = {
  title?: string | null;
  cover_id?: number | null;
  author_name?: string | null;
};

/** `/work/<id>`, with the preview as params when there is a title to show. */
export function workHref(id: string, preview?: PreviewSource | null): string {
  const base = `/work/${encodeURIComponent(id)}`;
  const title = preview?.title?.trim();
  if (!title) return base;
  const params = [`title=${encodeURIComponent(title)}`];
  if (preview?.cover_id != null && Number.isFinite(preview.cover_id)) params.push(`cover=${preview.cover_id}`);
  const author = preview?.author_name?.trim();
  if (author) params.push(`author=${encodeURIComponent(author)}`);
  return `${base}?${params.join('&')}`;
}

/** The preview a book detail route was opened with, or null without a title. */
export function previewFromParams(params: { title?: string | string[]; cover?: string | string[]; author?: string | string[] }): WorkPreview | null {
  const one = (v?: string | string[]) => (Array.isArray(v) ? v[0] : v)?.trim() || null;
  const title = one(params.title);
  if (!title) return null;
  const cover = Number(one(params.cover));
  return {
    title,
    coverId: Number.isInteger(cover) && cover > 0 ? cover : null,
    author: one(params.author),
  };
}
