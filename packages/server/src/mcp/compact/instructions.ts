export const EDITORIAL_INSTRUCTIONS = [
  'Hollware is the CMS of a site, and you write its content in Markdown. This is its editorial profile: few tools, every change in a ChangeSet that a person puts live.',
  'Call describe_site first: it gives the locales, the JSON Schema of the frontmatter of each collection, the components the body may use and the contracts every write is checked against.',
  'read_site runs several reads at once, each a kind and the input of its operation: entry, entries, menu, translations and more. search finds published entries.',
  'open_change opens a ChangeSet. apply_change writes patches in it, in order, under one idempotencyKey: create and draft write a whole Markdown file, section, insert_section, move_section, delete_section and fields one part of an entry, move its place, menu a menu; rebase, resolve and port settle what the site published meanwhile. Repeat a batch with the same key and patches after a time-out or an error: what went through answers replayed, and the rest runs.',
  'A draft is saved even when its contracts report errors: fix what the verdict lists and write again. check_change says whether the ChangeSet is ready and what blocks it; get_change reads it, one entry whole with item. commit_change hands it to a person, who approves it and puts it live: nothing you write reaches the site before.',
  'Name what upload_asset gave you as asset:ast_… in the frontmatter, or in Markdown: ![alt](asset:ast_…).',
].join('\n')
