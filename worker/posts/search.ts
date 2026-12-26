import type { Post } from "../../shared/contracts";
import type { Env, PostRow } from "../shared/platform";
import { likePattern, normalizeSearch } from "../shared/search";
import {
  allPosts,
  postSelect,
  serializePosts,
  viewerFilter,
  viewerSelectParams,
} from "./queries";

function isMissingSearchIndex(error: unknown): boolean {
  return error instanceof Error && /posts_fts/.test(error.message);
}

export async function searchPosts(
  env: Env,
  viewerId: string | null,
  queryText: string,
): Promise<{ query: string; posts: Post[] }> {
  const query = normalizeSearch(queryText);
  if (!query) return { query, posts: [] };
  const filter = viewerFilter(viewerId);
  const pattern = likePattern(query);
  const matches =
    "(p.text LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.handle LIKE ? ESCAPE '\\')";
  const run = (candidates: string, candidateParams: string[]) =>
    allPosts<PostRow>(
      env.DB.prepare(
        `${postSelect(viewerId)}
         WHERE p.deleted_at IS NULL
           AND ${filter.condition}
           ${candidates}
           AND ${matches}
         ORDER BY p.created_at DESC, p.id DESC
         LIMIT 50`,
      ).bind(
        ...viewerSelectParams(viewerId),
        ...filter.params,
        ...candidateParams,
        pattern,
        pattern,
        pattern,
      ),
    );

  let rows: PostRow[];
  if ([...query].length >= 3) {
    try {
      rows = await run(
        `AND p.id IN (
           SELECT post_id FROM posts_fts WHERE posts_fts MATCH ?
           UNION
           SELECT sp.id FROM posts sp
           WHERE sp.author_id IN (
             SELECT su.id FROM users su
             WHERE su.name LIKE ? ESCAPE '\\' OR su.handle LIKE ? ESCAPE '\\'
           )
         )`,
        [`"${query.replace(/"/g, '""')}"`, pattern, pattern],
      );
    } catch (error) {
      if (!isMissingSearchIndex(error)) throw error;
      rows = await run("", []);
    }
  } else {
    rows = await run("", []);
  }

  return {
    query,
    posts: await serializePosts(env, rows, viewerId),
  };
}

export async function pruneSearchIndex(env: Env): Promise<void> {
  try {
    await env.DB.prepare(
      `DELETE FROM posts_fts WHERE NOT EXISTS (
         SELECT 1 FROM posts p
         WHERE p.id = posts_fts.post_id AND p.text = posts_fts.text
       )`,
    ).run();
  } catch (error) {
    if (!isMissingSearchIndex(error)) throw error;
  }
}
