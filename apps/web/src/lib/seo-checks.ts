/**
 * The SEO checks this version runs and has words for (title, meaning, how to
 * fix) under `seo.checks`. A finding of a check left out here (an older or
 * newer worker) shows its raw name.
 */
export const SEO_CHECKS = new Set([
  'not_for_search',
  'robots_error',
  'robots_blocks_all',
  'robots_missing',
  'noindex',
  'sitemap_missing',
  'sitemap_invalid',
  'sitemap_broken',
  'sitemap_redirects',
  'sitemap_noindex',
  'canonical_missing',
  'canonical_elsewhere',
  'title_missing',
  'title_length',
  'description_missing',
  'lang_missing',
  'open_graph_missing',
  'open_graph_image_broken',
  'structured_data_missing',
  'structured_data_invalid',
  'broken_links',
])
